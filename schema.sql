CREATE TABLE IF NOT EXISTS listings (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('sale','rent','buy-wanted','rent-wanted')),
  type TEXT NOT NULL CHECK (type IN ('House','Residential Plot','Apartment','Commercial')),
  title TEXT NOT NULL,
  city TEXT NOT NULL,
  location TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  area TEXT NOT NULL,
  beds INTEGER,
  baths INTEGER,
  description TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','archived')),
  rejection_reason TEXT,
  created_at TEXT NOT NULL,
  reviewed_at TEXT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS listings_status_date ON listings(status,created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  position INTEGER NOT NULL,
  size INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS photos_listing ON photos(listing_id,position);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS inquiries (
  id TEXT PRIMARY KEY,
  listing_id TEXT REFERENCES listings(id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  interest TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','closed')),
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS inquiries_status_date ON inquiries(status,created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS submit_limits (
  bucket TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
