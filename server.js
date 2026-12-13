require('dotenv').config();
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const MIN_ORDER = Number(process.env.MIN_ORDER_VALUE || 7999);
const db = new Database(path.join(__dirname, 'papernest.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS admins (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT DEFAULT '',
 category TEXT DEFAULT 'Stationery', price INTEGER NOT NULL CHECK(price >= 0),
 image_url TEXT DEFAULT '', stock INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS orders (
 id INTEGER PRIMARY KEY AUTOINCREMENT, order_code TEXT UNIQUE NOT NULL,
 customer_name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT DEFAULT '',
 address TEXT NOT NULL, city TEXT NOT NULL, pincode TEXT NOT NULL,
 items_json TEXT NOT NULL, subtotal INTEGER NOT NULL, total INTEGER NOT NULL,
 utr TEXT NOT NULL, screenshot_path TEXT NOT NULL,
 payment_status TEXT NOT NULL DEFAULT 'pending',
 order_status TEXT NOT NULL DEFAULT 'awaiting_payment_verification',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

const adminCount = db.prepare('SELECT COUNT(*) AS n FROM admins').get().n;
if (!adminCount) {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (username && password && password !== 'replace-this-with-a-strong-password') {
    db.prepare('INSERT INTO admins(username,password_hash) VALUES(?,?)').run(username, bcrypt.hashSync(password, 12));
  } else {
    console.warn('ADMIN NOT CREATED. Set ADMIN_USERNAME and ADMIN_PASSWORD in environment before first start.');
  }
}
const defaults = {
  store_name: process.env.STORE_NAME || 'PaperNest',
  min_order_value: String(MIN_ORDER),
  delivery_charge: '0',
  upi_qr_path: '',
  upi_id: ''
};
for (const [k,v] of Object.entries(defaults)) {
  db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)').run(k,v);
}

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({limit:'1mb'}));
app.use(express.urlencoded({extended:true}));
app.use(session({
  secret: process.env.SESSION_SECRET || 'unsafe-development-secret-change-me',
  resave: false, saveUninitialized: false,
  cookie: { httpOnly:true, sameSite:'lax', secure: process.env.NODE_ENV === 'production', maxAge: 8*60*60*1000 }
}));
app.use('/uploads', express.static(path.join(__dirname,'uploads')));
app.use(express.static(path.join(__dirname,'public')));

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(__dirname,'uploads')),
  filename: (req, file, cb) => {
    const ext = ({'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp'})[file.mimetype] || '';
    cb(null, crypto.randomBytes(16).toString('hex') + ext);
  }
});
const upload = multer({
  storage,
  limits: {fileSize: 5*1024*1024},
  fileFilter: (req,file,cb) => {
    const ok = ['image/jpeg','image/png','image/webp'].includes(file.mimetype);
    cb(ok ? null : new Error('Only JPG, PNG or WEBP images are allowed'), ok);
  }
});
const limiter = rateLimit({windowMs:15*60*1000, limit:30, standardHeaders:true, legacyHeaders:false});
const adminOnly = (req,res,next) => req.session.admin ? next() : res.status(401).json({error:'Admin login required'});
const setting = key => db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value || '';
const setSetting = (key,value) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,String(value));

app.get('/api/store', (req,res) => res.json({
  name:setting('store_name'), minOrder:Number(setting('min_order_value')||7999),
  deliveryCharge:0, qrPath:setting('upi_qr_path'), upiId:setting('upi_id')
}));
app.get('/api/products', (req,res) => {
  const rows = db.prepare('SELECT id,name,description,category,price,image_url AS image,stock FROM products WHERE active=1 ORDER BY id DESC').all();
  res.json(rows);
});
app.post('/api/orders', limiter, upload.single('screenshot'), (req,res) => {
  try {
    const {name,phone,email='',address,city,pincode,utr,items} = req.body;
    if (!name || !phone || !address || !city || !pincode || !utr || !req.file || !items) return res.status(400).json({error:'Please complete all required fields and upload a payment screenshot.'});
    if (!/^[A-Za-z0-9-]{6,30}$/.test(utr.trim())) return res.status(400).json({error:'Enter a valid UTR / transaction reference (6–30 letters or numbers).'});
    const parsed = JSON.parse(items);
    if (!Array.isArray(parsed) || !parsed.length) return res.status(400).json({error:'Your cart is empty.'});
    let subtotal = 0;
    const safeItems = [];
    for (const item of parsed) {
      const product = db.prepare('SELECT id,name,price,stock FROM products WHERE id=? AND active=1').get(Number(item.id));
      const qty = Math.max(1,Math.min(50,Number(item.qty)||1));
      if (!product || product.stock < qty) return res.status(400).json({error:'A product is unavailable or has insufficient stock. Please refresh your cart.'});
      subtotal += product.price * qty;
      safeItems.push({id:product.id,name:product.name,price:product.price,qty});
    }
    if (subtotal < Number(setting('min_order_value')||7999)) return res.status(400).json({error:`Minimum order value is ₹${Number(setting('min_order_value')||7999).toLocaleString('en-IN')}.`});
    const code = 'PN' + Date.now().toString().slice(-8) + crypto.randomBytes(2).toString('hex').toUpperCase();
    const screenshotPath = '/uploads/' + path.basename(req.file.path);
    db.prepare(`INSERT INTO orders(order_code,customer_name,phone,email,address,city,pincode,items_json,subtotal,total,utr,screenshot_path)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(code,name.trim(),phone.trim(),email.trim(),address.trim(),city.trim(),pincode.trim(),JSON.stringify(safeItems),subtotal,subtotal,utr.trim(),screenshotPath);
    res.json({ok:true,orderCode:code,message:'Order submitted. Payment is pending manual verification.'});
  } catch(e) { res.status(400).json({error:'Could not submit order. Please check the form and try again.'}); }
});

app.post('/api/admin/login', limiter, (req,res) => {
  const {username,password} = req.body;
  const admin = db.prepare('SELECT * FROM admins WHERE username=?').get(username);
  if (!admin || !bcrypt.compareSync(password||'',admin.password_hash)) return res.status(401).json({error:'Invalid username or password.'});
  req.session.admin = {id:admin.id,username:admin.username};
  res.json({ok:true,username:admin.username});
});
app.post('/api/admin/logout', adminOnly, (req,res) => req.session.destroy(()=>res.json({ok:true})));
app.get('/api/admin/me', (req,res) => res.json({loggedIn:!!req.session.admin,username:req.session.admin?.username||''}));
app.get('/api/admin/orders', adminOnly, (req,res) => {
  const rows = db.prepare('SELECT * FROM orders ORDER BY id DESC').all().map(o=>({...o,items:JSON.parse(o.items_json)}));
  res.json(rows);
});
app.patch('/api/admin/orders/:id', adminOnly, (req,res) => {
  const {paymentStatus,orderStatus} = req.body;
  const allowedPayment = ['pending','verified','rejected'];
  const allowedOrder = ['awaiting_payment_verification','processing','shipped','delivered','cancelled'];
  if (!allowedPayment.includes(paymentStatus) || !allowedOrder.includes(orderStatus)) return res.status(400).json({error:'Invalid status.'});
  db.prepare('UPDATE orders SET payment_status=?,order_status=? WHERE id=?').run(paymentStatus,orderStatus,Number(req.params.id));
  res.json({ok:true});
});
app.get('/api/admin/products', adminOnly, (req,res) => res.json(db.prepare('SELECT * FROM products ORDER BY id DESC').all()));
app.post('/api/admin/products', adminOnly, (req,res) => {
  const {name,description='',category='Stationery',price,image_url='',stock=0} = req.body;
  if (!name || !Number.isFinite(Number(price)) || Number(price)<0) return res.status(400).json({error:'Product name and valid price are required.'});
  const result = db.prepare('INSERT INTO products(name,description,category,price,image_url,stock) VALUES(?,?,?,?,?,?)').run(name,description,category,Number(price),image_url,Math.max(0,Number(stock)||0));
  res.json({ok:true,id:result.lastInsertRowid});
});
app.put('/api/admin/products/:id', adminOnly, (req,res) => {
  const {name,description='',category='Stationery',price,image_url='',stock=0,active=1} = req.body;
  db.prepare('UPDATE products SET name=?,description=?,category=?,price=?,image_url=?,stock=?,active=? WHERE id=?')
    .run(name,description,category,Number(price),image_url,Math.max(0,Number(stock)||0),active?1:0,Number(req.params.id));
  res.json({ok:true});
});
app.delete('/api/admin/products/:id', adminOnly, (req,res) => {
  db.prepare('UPDATE products SET active=0 WHERE id=?').run(Number(req.params.id));
  res.json({ok:true});
});
app.post('/api/admin/qr', adminOnly, upload.single('qr'), (req,res) => {
  if (!req.file) return res.status(400).json({error:'Upload a QR image.'});
  const publicPath = '/uploads/' + path.basename(req.file.path);
  setSetting('upi_qr_path',publicPath);
  res.json({ok:true,qrPath:publicPath});
});
app.post('/api/admin/settings', adminOnly, (req,res) => {
  const {upi_id,min_order_value,store_name} = req.body;
  if (upi_id !== undefined) setSetting('upi_id',upi_id);
  if (min_order_value !== undefined && Number(min_order_value)>=1) setSetting('min_order_value',Number(min_order_value));
  if (store_name) setSetting('store_name',store_name);
  res.json({ok:true});
});

app.listen(PORT,()=>console.log(`PaperNest running at http://localhost:${PORT}`));
