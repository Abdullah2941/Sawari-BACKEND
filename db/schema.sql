-- Sawari / Qafila database (PostgreSQL). Safe to run more than once on a fresh database.

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('admin','owner','client')),
  full_name TEXT NOT NULL,
  father_name TEXT,
  cnic TEXT,                       -- owners only; clients are not asked for CNIC
  phone TEXT,
  address TEXT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  cnic_image TEXT,                 -- private file (admin only)
  license_image TEXT,              -- private file (admin only)
  license_expiry DATE,
  profile_pic TEXT,
  banner TEXT,
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en','ur')),
  email_verified BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','blocked')),
  chat_strikes INT NOT NULL DEFAULT 0,       -- times the user tried to share a number or link
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'verify' CHECK (purpose IN ('verify','reset')),
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  used BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS vehicles (
  id SERIAL PRIMARY KEY,
  owner_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('bus','car','van')),   -- Bus/Coaster, Car, Hiace/Van
  plate_number TEXT NOT NULL,
  plate_norm TEXT NOT NULL UNIQUE,                          -- KHI4821, used for the blocklist
  plate_image TEXT NOT NULL,                                -- private file
  registered_owner_name TEXT NOT NULL,                      -- must match the Excise record
  seats INT,
  description TEXT,
  has_ac BOOLEAN NOT NULL DEFAULT false,
  has_sound BOOLEAN NOT NULL DEFAULT false,
  photos TEXT[] NOT NULL DEFAULT '{}',
  fitness_expiry DATE,
  insurance_expiry DATE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
  excise_note TEXT,
  verified_at TIMESTAMPTZ,
  verified_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Prices are never public. The owner's rate card only produces a SUGGESTED quote that the owner sees.
CREATE TABLE IF NOT EXISTS rate_cards (
  vehicle_id INT PRIMARY KEY REFERENCES vehicles(id) ON DELETE CASCADE,
  per_km NUMERIC(10,2),
  per_day NUMERIC(12,2),             -- minimum charge for each day of the trip
  min_charge NUMERIC(12,2),
  waiting_per_hour NUMERIC(10,2),
  night_charge NUMERIC(10,2),
  fixed_routes JSONB NOT NULL DEFAULT '[]',   -- [{"from":"Karachi","to":"Hyderabad","price":45000,"two_way":true}]
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS favorites (
  client_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vehicle_id INT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  PRIMARY KEY (client_id, vehicle_id)
);

-- Rejected plates cannot come back until an admin removes them from this table.
CREATE TABLE IF NOT EXISTS blocked_plates (
  plate_norm TEXT PRIMARY KEY,
  reason TEXT,
  blocked_by INT REFERENCES users(id),
  blocked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Drivers employed by a transport owner (they do not log in).
CREATE TABLE IF NOT EXISTS drivers (
  id SERIAL PRIMARY KEY,
  owner_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  cnic TEXT,
  phone TEXT,
  license_no TEXT,
  license_expiry DATE,
  monthly_salary NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (monthly_salary >= 0),
  vehicle_id INT REFERENCES vehicles(id) ON DELETE SET NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS salary_payments (
  id SERIAL PRIMARY KEY,
  driver_id INT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  owner_id INT NOT NULL REFERENCES users(id),
  month CHAR(7) NOT NULL,                 -- 2026-12
  amount NUMERIC(12,2) NOT NULL,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (driver_id, month)
);

-- A booking starts as a quote REQUEST. Owner and client negotiate; when one side accepts it becomes 'booked'.
CREATE TABLE IF NOT EXISTS bookings (
  id SERIAL PRIMARY KEY,
  vehicle_id INT NOT NULL REFERENCES vehicles(id),
  client_id INT NOT NULL REFERENCES users(id),
  trip_date DATE NOT NULL,
  days INT NOT NULL DEFAULT 1 CHECK (days BETWEEN 1 AND 30),
  pickup_time TIME,
  pickup_location TEXT NOT NULL,
  destination TEXT NOT NULL,
  passengers INT,
  distance_km NUMERIC(8,1),
  notes TEXT,
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash','easypaisa','jazzcash','bank')),
  suggested_amount NUMERIC(12,2),          -- from the owner's rate card (owner only)
  suggestion JSONB,
  agreed_amount NUMERIC(12,2),             -- set when a side accepts
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN
    ('requested','quoted','countered','booked','in_progress','completed','cancelled','rejected','expired')),
  start_code TEXT,                         -- client tells this to the driver at pickup
  share_token TEXT UNIQUE,                 -- family tracking link
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_by TEXT,
  cancel_reason TEXT,
  rating INT CHECK (rating BETWEEN 1 AND 5),
  review TEXT,
  rated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bookings_vehicle_idx ON bookings (vehicle_id, status);
CREATE INDEX IF NOT EXISTS bookings_client_idx ON bookings (client_id);

-- One row per vehicle per day, only for agreed bookings. The UNIQUE rule makes double booking impossible.
CREATE TABLE IF NOT EXISTS booking_days (
  booking_id INT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  vehicle_id INT NOT NULL REFERENCES vehicles(id),
  day DATE NOT NULL,
  PRIMARY KEY (booking_id, day),
  UNIQUE (vehicle_id, day)
);

CREATE TABLE IF NOT EXISTS offers (
  id SERIAL PRIMARY KEY,
  booking_id INT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  by_role TEXT NOT NULL CHECK (by_role IN ('owner','client')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','superseded')),
  valid_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS offers_booking_idx ON offers (booking_id, id);

-- Money flow: pending -> held (confirmed by admin or gateway) -> released (trip done) -> owner payout.
-- Cash trips: pending -> cash_collected (owner has the cash and owes Sawari the commission) -> settled.
CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  booking_id INT NOT NULL UNIQUE REFERENCES bookings(id),
  amount NUMERIC(12,2) NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('cash','easypaisa','jazzcash','bank')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','held','released','cash_collected','settled','refunded')),
  commission NUMERIC(12,2) NOT NULL DEFAULT 0,
  owner_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  reference TEXT,                          -- transfer reference typed by the client
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS payouts (
  id SERIAL PRIMARY KEY,
  owner_id INT NOT NULL REFERENCES users(id),
  payment_id INT NOT NULL UNIQUE REFERENCES payments(id),
  amount NUMERIC(12,2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'due' CHECK (status IN ('due','paid')),
  reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS messages (
  id SERIAL PRIMARY KEY,
  booking_id INT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  sender_id INT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_booking_idx ON messages (booking_id, id);

-- Messages blocked for sharing a number, email or link (kept so the admin can review).
CREATE TABLE IF NOT EXISTS chat_flags (
  id SERIAL PRIMARY KEY,
  booking_id INT REFERENCES bookings(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  reviewed BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS trip_locations (
  id SERIAL PRIMARY KEY,
  booking_id INT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  recorded_by INT REFERENCES users(id),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trip_loc_idx ON trip_locations (booking_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT,
  read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notif_user_idx ON notifications (user_id, read, created_at DESC);

CREATE TABLE IF NOT EXISTS complaints (
  id SERIAL PRIMARY KEY,
  booking_id INT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  raised_by INT NOT NULL REFERENCES users(id),
  against_user INT NOT NULL REFERENCES users(id),
  category TEXT NOT NULL CHECK (category IN ('no_show','overcharge','vehicle_condition','behaviour','safety','other')),
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_review','resolved')),
  resolution TEXT,
  resolved_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

-- Every login, failed login and important action, with time.
CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id),
  role TEXT,
  action TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}',
  ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_time_idx ON audit_logs (created_at DESC);
