# PaperNest — Stationery Store Starter

A runnable Node.js + SQLite starter for a real stationery storefront with manual UPI payment verification.

## Included
- Customer storefront, product catalogue, cart and checkout
- ₹7,999 minimum order value (editable in admin)
- Free delivery (₹0)
- UPI QR display and UTR + payment screenshot upload
- Orders saved in SQLite with `pending` payment status
- Admin login, product add/hide, order review and status management
- QR image and UPI ID can be updated from admin settings

## Important payment workflow
This does **not** process or verify money automatically. A customer can submit an order and upload a screenshot, but the order stays `pending` until an admin independently checks the UPI/bank account and marks it verified. Never mark a payment verified from a screenshot or UTR alone.

## Run locally
1. Install Node.js 20+.
2. Copy `.env.example` to `.env` and set a strong `SESSION_SECRET`, `ADMIN_USERNAME`, and `ADMIN_PASSWORD`.
3. Install dependencies: `npm install`
4. Start: `npm start`
5. Open `http://localhost:3000`
6. Admin: `http://localhost:3000/admin.html`

Set environment variables in your hosting provider before first launch. The first admin account is created only on the first database initialization. Do not use the sample password in production.

## Before public launch
- Deploy behind HTTPS.
- Replace Express's default in-memory session store with a persistent session store (for example, connect-sqlite3 or Redis).
- Add CSRF protection and stronger validation / phone OTP if needed.
- Configure automated database and uploads backups.
- Add a privacy policy, terms, shipping/returns policy and customer support contact.
- Restrict upload access, scan uploads, and configure retention/deletion rules for customer payment screenshots and personal information.
- Set secure hosting permissions and keep secrets out of source control.
- Test payment reconciliation and order fulfilment end-to-end.
- Add stock decrement / reservation and customer order lookup before accepting live traffic.
- Use a business UPI QR that belongs to you; never ask customers for UPI PIN, OTP, card PIN or banking password.

## Notes
Product images may be supplied as image URLs through the admin product form. QR uploads accept JPG, PNG and WEBP up to 5 MB.
