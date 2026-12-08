# Qafila shared backend (one API for all 3 frontends)

This backend is intended to be shared by:
- `qafila-client-web` (localhost:3000)
- `qafila-owner-web` (localhost:3001)
- `qafila-admin-web` (localhost:3002)

All three frontends point to the same API at `http://localhost:4000`. The backend uses **Node.js + Express + MongoDB Atlas + Socket.IO + JWT + Nodemailer**. Email OTPs are sent through your SMTP mailbox.

## 1) Requirements
1. Install Node.js LTS (18 or newer; 20 LTS recommended).
2. Create a MongoDB Atlas cluster and database user.
3. Have a mailbox for sending OTPs. Gmail users should create a Google **App Password**; do not use the normal Gmail login password.

## 2) MongoDB Atlas setup
1. Sign in at https://cloud.mongodb.com/
2. Create a project and a free/shared cluster.
3. In **Database Access**, create a database user and password.
4. In **Network Access**, add your current public IP. For local testing only, `0.0.0.0/0` allows access from anywhere; it is less secure, so restrict it before production.
5. Open **Database > Connect > Drivers**, choose Node.js, and copy the connection string.
6. Replace `<password>` with your database user's password (URL-encode special characters such as `@`, `#`, `/` if needed), and put `/qafila` before the query string. Example:
   `mongodb+srv://qafila_user:ENCODED_PASSWORD@cluster0.xxxxx.mongodb.net/qafila?retryWrites=true&w=majority`

## 3) Email / OTP configuration (Gmail example)
The email address and its app password go in the backend `.env`, not in any of the three frontend `config.js` files.

For Gmail:
1. Turn on 2-Step Verification for the Google account.
2. Open Google Account > Security > App passwords.
3. Create an app password (e.g. name it `Qafila Backend`).
4. Copy the 16-character app password. Google may display spaces; paste it without spaces into `SMTP_PASS`.

Set these values in `.env`:
- `SMTP_USER=youraddress@gmail.com` — the sender email address.
- `SMTP_PASS=your-16-character-app-password` — the Google App Password, **not** your Gmail account password.
- `MAIL_FROM="Qafila <youraddress@gmail.com>"` — sender name/address.
- Keep Gmail SMTP values as supplied in `.env.example`: host `smtp.gmail.com`, port `587`, secure `false`.

When a client or owner signs up, the backend sends a 6-digit OTP to the email entered in that signup form. Password reset also sends a code. OTP expires after 5 minutes.

**Important for testing:** While `NODE_ENV` is not `production`, the backend ALWAYS prints the OTP in the terminal (even when SMTP is configured). Look for a block like:

```
================================================
[DEV OTP] purpose=verification
[DEV OTP] email  =user@example.com
[DEV OTP] code   =483920
[DEV OTP] expires in 5 minutes
================================================
```

Copy that 6-digit code and enter it on the verify screen. For real email delivery you must set a valid Gmail App Password (or other SMTP) in `.env`. If SMTP fails in development, signup still works and the OTP remains visible in the terminal.

## 4) Configure backend
1. Extract this folder.
2. Open a terminal inside `qafila-backend`.
3. Run:
   ```bash
   npm install
   ```
4. Copy `.env.example` to a new file named `.env`.
   - Windows PowerShell: `Copy-Item .env.example .env`
   - CMD: `copy .env.example .env`
5. Open `.env` in VS Code / Notepad and fill in:
   - `MONGODB_URI` — your Atlas connection string.
   - `JWT_SECRET` — a random secret at least 32 characters long.
   - `SMTP_USER` — the email address used to send OTP.
   - `SMTP_PASS` — the Gmail App Password (or SMTP provider password).
   - `MAIL_FROM` — sender display name/email.
   - `ADMIN_EMAIL` — the admin login email you want.
   - `ADMIN_PASSWORD` — a strong admin password.
6. Save `.env`. Do not upload it to GitHub or send it to anyone.
7. Start the API:
   ```bash
   npm run dev
   ```
8. Check `http://localhost:4000/api/health`. It should return `ok: true` and database `connected`.

On first start, if `ADMIN_EMAIL` and `ADMIN_PASSWORD` are set, the backend creates the first admin account automatically. Use those exact values on the admin website. If you change them later, the already-created admin password is not automatically reset.

## 5) Run all 3 frontends (3 separate terminals)
Keep the backend running in terminal 1. Then open three more terminals:

**Client**
```powershell
cd path\to\qafila-client-web
npm run dev
```
Open `http://localhost:3000`

**Owner**
```powershell
cd path\to\qafila-owner-web
npm run dev
```
Open `http://localhost:3001`

**Admin**
```powershell
cd path\to\qafila-admin-web
npm run dev
```
Open `http://localhost:3002`

The supplied `config.js` files already point at `http://localhost:4000`; no API URL change is needed for local testing. Keep `CLIENT_ORIGIN` in `.env` as:
`http://localhost:3000,http://localhost:3001,http://localhost:3002`

## 6) Account flow
- **Client:** Sign up on the client website. Enter the user's own email address and create a password (8+ characters). Enter the 6-digit OTP received at that email, then log in.
- **Owner:** Sign up on the owner website. Enter owner details and upload CNIC/license images. Verify the email OTP. The owner remains `pending` until an admin changes the owner's status to `active` in the admin Users screen.
- **Admin:** Log in on the admin website using `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `.env`. This is the first admin created on backend startup.

The password a person chooses during signup is their account login password. It is **not** the email SMTP password. Only the backend `.env` contains the SMTP app password.

## 7) Socket.IO
The frontends already load the Socket.IO browser client and use `notification`, `message`, `booking-update`, `location`, `join-booking`, `join-trip` events. This backend implements authenticated sockets and booking/trip rooms. Keep the Socket.IO server on the same backend port (4000); do not create a separate backend for each portal.

## 8) Deployment notes
- Deploy this backend as one Node service (Render, Railway, VPS, etc.) and use MongoDB Atlas.
- Set all `.env` variables in the hosting provider's environment-variable settings; do not upload `.env`.
- Use HTTPS for the backend and update `API_URL` in all three frontend `config.js` files to the same backend URL.
- Update `CLIENT_ORIGIN` to the exact deployed client, owner, and admin origins, comma-separated.
- Keep the database IP allowlist restricted. Use a strong JWT secret and admin password.
- For production email delivery, use a properly authenticated SMTP provider and verify sender/domain as required.

## 9) Important limitations / things you still need to complete
This is a functional integration foundation for the supplied frontends, not a finished audited production marketplace. Before taking real bookings/payments:
- Connect a real Sindh Excise verification provider/process; current vehicle approval is an admin decision, not an automatic Excise API lookup.
- Connect an actual payment gateway and payout reconciliation. Current payment records track references/statuses; no money is charged or transferred automatically.
- Implement persistent client favorites, richer vehicle review aggregation, image/document authorization policies and retention rules.
- Review the admin blocked-plate workflow and add the business-specific blocklist rules you want.
- Add production monitoring, backups, automated tests, audit/security review, privacy policy and terms.
- Validate business rules for cancellation/refunds, date overlap, commission settlement, driver payroll and dispute handling with your actual operating policy.
- The live location feature requires the user to grant browser location permission and use HTTPS (localhost is allowed for development).

Never paste your SMTP password, Atlas password, JWT secret, or users' OTPs into chat or frontend files.
