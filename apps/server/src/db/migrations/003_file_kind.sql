-- Add extensible file kind discriminator column for pages

ALTER TABLE pages ADD COLUMN kind TEXT NOT NULL DEFAULT 'note';
