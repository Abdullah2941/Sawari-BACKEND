# Sawari / Qafila backend (API)

The three web apps (client, owner, admin) are separate projects in `sawari-frontends`. List their addresses in `CLIENT_ORIGIN` in `.env`.

## Part 1

Node.js + Express + PostgreSQL + Socket.io. Roles: **admin**, **owner** (transport owner), **client**.

## Run it
1. Install Node 20+ and PostgreSQL. Create a database called `sawari`.
2. `cp .env.example .env` and fill it in (JWT_SECRET must be long and random).
3. `npm install`
4. `npm run migrate` (creates tables; `npm run migrate:reset` wipes and recreates, development only), then `npm run seed-admin`.
5. Configure either SMTP or EmailJS for OTP delivery, then run `npm run dev`. Without either configuration, the email OTP prints in the terminal. For EmailJS, set `EMAILJS_SERVICE_ID`, `EMAILJS_TEMPLATE_ID`, and `EMAILJS_PUBLIC_KEY`; the template must use `to_email` and `otp_code` parameters by default. These parameter names can be changed with `EMAILJS_EMAIL_PARAM` and `EMAILJS_OTP_PARAM`. EmailJS takes precedence over SMTP when `EMAILJS_SERVICE_ID` is set.
6. `npm test` runs the logic checks (chat filter, quote suggestion, day maths).

## The booking flow (no public prices)
1. Client: `POST /api/bookings` (vehicle, date, days, route, passengers). Status `requested`. Owner is notified.
2. Owner: `POST /api/bookings/:id/offers {amount}`. Status `quoted`. The owner also sees a suggested amount made from the vehicle's rate card.
3. Client: accept (`POST /:id/accept`) or counter (`POST /:id/offers {amount}`, status `countered`). Owner can accept the counter or quote again.
4. On accept: days are locked (double booking impossible), price is fixed, a 4-digit start code and a family share link are created, a payment record is made (commission calculated).
5. Pickup: owner enters the client's code (`POST /:id/start`). Live location flows over Socket.io.
6. Owner completes the trip (`POST /:id/complete`). Held money is released and a payout becomes due; cash trips record commission owed to Sawari.
7. Client rates (`POST /:id/rate`). Either side can open a complaint (`POST /api/complaints`).

## Main endpoints
| Area | Endpoints |
|---|---|
| Auth | `POST /api/auth/signup`, `verify-otp`, `resend-otp`, `login`, `admin-login`, `forgot-password`, `reset-password`, `change-password`, `GET /me`, `PATCH /profile` |
| Vehicles | `GET /api/vehicles` (filters: type, ac, sound, min_seats, date), `/:id`, `/:id/availability`, `/mine`, `POST /`, `PUT /:id`, `/:id/rate-card`, favorites |
| Bookings | list, detail, `offers`, `accept`, `decline`, `cancel`, `payment-reference`, `start`, `complete`, `rate`, `share-link`, `messages`, `location` |
| Owner | `drivers` (+ salary `pay`), `fleet`, `dashboard`, `earnings`, `payouts`, `commission-due` |
| Client | `GET /api/client/dashboard` |
| Notifications | `GET /api/notifications`, `POST /read-all`, `POST /:id/read` |
| Complaints | `POST /api/complaints`, `GET /mine` |
| Public | `GET /api/track/:token` (family link, no login, no names or prices) |
| Admin | `overview`, `users`, `vehicles` (verify, reject), `blocked-plates`, `payments` (held, commission-settled), `payouts`, `salary-payments`, `complaints`, `flagged-chats`, `expiring-documents`, `audit-logs` |
| Files | `GET /api/files/public/:name` (logged in), `/private/:name` (admin only: CNIC, license, plate) |

## Socket.io events
Connect with `io(URL, { auth: { token } })`. Client sends `join-booking`, `join-trip`, `location`. Server sends `notification`, `booking-update`, `message`, `location`.

## Privacy rules built in
Owners never get a client's phone or email, clients never get driver phones, prices are never public, CNIC and license images are admin only, every login and action is saved in `audit_logs`.

## Honest limits
- Written and checked for syntax and logic here, but **not yet run against a live PostgreSQL**. Run `npm install` and try each flow before relying on it. A smoke-test script comes in part 2.
- No payment gateway yet (needs a merchant account). Payments are recorded and the admin confirms transfers.
- Excise verification is manual. Photos are stored on the server disk (move to cloud storage before launch).
