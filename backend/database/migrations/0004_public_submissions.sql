CREATE TABLE IF NOT EXISTS newsletter_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL
    CHECK (length(email) BETWEEN 3 AND 320),
  terms_accepted BOOLEAN NOT NULL DEFAULT TRUE
    CHECK (terms_accepted),
  source TEXT NOT NULL DEFAULT 'startupflash-web'
    CHECK (source = 'startupflash-web'),
  subscribed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS newsletter_subscriptions_email_lower_unique
  ON newsletter_subscriptions (lower(email));

CREATE TABLE IF NOT EXISTS featured_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name TEXT NOT NULL CHECK (length(first_name) BETWEEN 1 AND 100),
  last_name TEXT NOT NULL CHECK (length(last_name) BETWEEN 1 AND 100),
  email TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  phone TEXT NOT NULL CHECK (length(phone) BETWEEN 1 AND 50),
  company_name TEXT NOT NULL CHECK (length(company_name) BETWEEN 1 AND 200),
  website TEXT NOT NULL CHECK (length(website) BETWEEN 1 AND 2048),
  linkedin TEXT NOT NULL DEFAULT '' CHECK (length(linkedin) <= 2048),
  category TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 100),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 5000),
  terms_accepted BOOLEAN NOT NULL DEFAULT TRUE CHECK (terms_accepted),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS featured_submissions_submitted_at_idx
  ON featured_submissions (submitted_at DESC);
CREATE INDEX IF NOT EXISTS featured_submissions_email_idx
  ON featured_submissions (lower(email));
