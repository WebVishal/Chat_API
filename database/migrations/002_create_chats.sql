CREATE TABLE IF NOT EXISTS chats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type VARCHAR(32) NOT NULL DEFAULT 'direct',
  direct_key VARCHAR(73),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_chats_type CHECK (type IN ('direct', 'group')),
  CONSTRAINT chk_chats_direct_key CHECK (
    (type = 'direct' AND direct_key IS NOT NULL)
    OR (type <> 'direct' AND direct_key IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_chats_direct_key
  ON chats (direct_key)
  WHERE type = 'direct';

CREATE INDEX IF NOT EXISTS idx_chats_updated_at_desc
  ON chats (updated_at DESC);
