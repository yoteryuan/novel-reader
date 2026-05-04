const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const DATA_FILE = path.join(__dirname, 'books.json');

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, '[]', 'utf-8');

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname)));
app.use('/uploads', express.static(UPLOAD_DIR));

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname);
        const baseName = path.basename(file.originalname, ext);
        const safeName = baseName.replace(/[^\u4e00-\u9fff\w\-]/g, '_');
        cb(null, safeName + '_' + Date.now() + ext);
    }
});
const upload = multer({
    storage,
    limits: { fileSize: 100 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (['.txt', '.utf8', '.text'].includes(ext)) {
            cb(null, true);
        } else {
            cb(new Error('仅支持 .txt 格式的文件'));
        }
    }
});

function readBooks() {
    try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8')); }
    catch { return []; }
}
function writeBooks(books) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(books, null, 2), 'utf-8');
}

function readFileContent(filePath) {
    const rawBuf = fs.readFileSync(filePath);
    const rawStr = rawBuf.toString('utf-8');
    if (!rawStr.includes('\ufffd')) return rawStr;
    try {
        const decoder = new TextDecoder('gbk');
        return decoder.decode(rawBuf);
    } catch {
        return rawStr.replace(/\ufffd/g, '');
    }
}

function parseChapters(text) {
    const chapters = [];
    const patterns = [
        /^[\s]*(第[零一二三四五六七八九十百千万〇\d]+[章节回卷集部篇].*?)$/gm,
        /^[\s]*(卷[零一二三四五六七八九十百千万〇\d]+.*?)$/gm,
        /^[\s]*(序[章言]|楔子|引子|尾声|番外).*$/gm,
    ];
    for (const pattern of patterns) {
        let match;
        while ((match = pattern.exec(text)) !== null) {
            chapters.push({ title: match[1].trim(), offset: match.index });
        }
        if (chapters.length >= 3) break;
    }
    if (chapters.length < 3) {
        const charsPerChapter = 5000;
        const total = text.length;
        let idx = 0, num = 1;
        while (idx < total) {
            const end = Math.min(idx + charsPerChapter, total);
            let breakAt = end;
            for (let i = end; i > idx + 2000; i--) {
                if (text[i] === '\n' && i > 0 && text[i - 1] === '\n') {
                    breakAt = i + 1; break;
                }
            }
            chapters.push({ title: '第' + num + '章', offset: idx });
            idx = breakAt; num++;
        }
    }
    return chapters;
}

function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

app.post('/api/books', upload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: '请选择文件' });
    try {
        const filePath = req.file.path;
        const text = readFileContent(filePath);
        const chapters = parseChapters(text);
        const book = {
            id: path.basename(filePath, path.extname(filePath)),
            title: path.basename(req.file.originalname, path.extname(req.file.originalname)),
            fileName: req.file.originalname,
            filePath: path.relative(__dirname, filePath).replace(/\\/g, '/'),
            fileSize: req.file.size,
            fileSizeDisplay: formatSize(req.file.size),
            totalChars: text.length,
            chapterCount: chapters.length,
            chapters: chapters,
            uploadTime: new Date().toISOString(),
            lastReadTime: null,
            lastReadChapter: 0
        };
        const books = readBooks();
        const existIdx = books.findIndex(b => b.title === book.title);
        if (existIdx >= 0) {
            try { fs.unlinkSync(path.join(__dirname, books[existIdx].filePath)); } catch {}
            books[existIdx] = book;
        } else {
            books.unshift(book);
        }
        writeBooks(books);
        res.json({ message: '上传成功', book });
    } catch (err) {
        res.status(500).json({ error: '文件处理失败: ' + err.message });
    }
});

app.get('/api/books', (req, res) => {
    const books = readBooks();
    const validBooks = books.filter(b => fs.existsSync(path.join(__dirname, b.filePath)));
    if (validBooks.length !== books.length) writeBooks(validBooks);
    res.json(validBooks);
});

app.get('/api/books/:id', (req, res) => {
    const books = readBooks();
    const book = books.find(b => b.id === req.params.id);
    if (!book) return res.status(404).json({ error: '书籍不存在' });
    res.json(book);
});

app.get('/api/books/:id/chapters/:chapterIndex', (req, res) => {
    const books = readBooks();
    const book = books.find(b => b.id === req.params.id);
    if (!book) return res.status(404).json({ error: '书籍不存在' });
    const chapterIdx = parseInt(req.params.chapterIndex);
    if (chapterIdx < 0 || chapterIdx >= book.chapters.length)
        return res.status(400).json({ error: '章节索引无效' });
    const filePath = path.join(__dirname, book.filePath);
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: '文件已被删除' });
    const text = readFileContent(filePath);
    const chapter = book.chapters[chapterIdx];
    const nextOffset = chapterIdx + 1 < book.chapters.length
        ? book.chapters[chapterIdx + 1].offset : text.length;
    const content = text.substring(chapter.offset, nextOffset).trim();
    book.lastReadTime = new Date().toISOString();
    book.lastReadChapter = chapterIdx;
    writeBooks(books);
    res.json({
        index: chapterIdx, title: chapter.title, content: content,
        prevIndex: chapterIdx > 0 ? chapterIdx - 1 : null,
        nextIndex: chapterIdx + 1 < book.chapters.length ? chapterIdx + 1 : null,
        totalChapters: book.chapters.length
    });
});

app.patch('/api/books/:id/progress', (req, res) => {
    const books = readBooks();
    const book = books.find(b => b.id === req.params.id);
    if (!book) return res.status(404).json({ error: '书籍不存在' });
    if (typeof req.body.chapter === 'number') book.lastReadChapter = req.body.chapter;
    book.lastReadTime = new Date().toISOString();
    writeBooks(books);
    res.json({ message: '进度已更新' });
});

app.delete('/api/books/:id', (req, res) => {
    let books = readBooks();
    const book = books.find(b => b.id === req.params.id);
    if (!book) return res.status(404).json({ error: '书籍不存在' });
    try { fs.unlinkSync(path.join(__dirname, book.filePath)); } catch {}
    books = books.filter(b => b.id !== req.params.id);
    writeBooks(books);
    res.json({ message: '删除成功' });
});

app.get('/api/search', (req, res) => {
    const keyword = (req.query.q || '').trim().toLowerCase();
    if (!keyword) return res.json([]);
    const books = readBooks();
    res.json(books.filter(b => b.title.toLowerCase().includes(keyword)));
});

app.listen(PORT, '0.0.0.0', () => {
    console.log('小说阅读器服务已启动: http://localhost:' + PORT);
});
