-- ============================================================================
-- V33__view_page.sql — saved and team views of the Jobs page (#982).
--
-- A view is a URL query string; `page` says which page replays it. Every row from
-- before this migration is a search view, and so is a row an older BFF writes
-- during a rollback (the DEFAULT). A name is taken per page, so both UNIQUE
-- constraints gain the column.
-- ============================================================================

ALTER TABLE saved_view
    ADD COLUMN page text NOT NULL DEFAULT 'search',
    ADD CONSTRAINT saved_view_page CHECK (page IN ('search', 'jobs')),
    DROP CONSTRAINT saved_view_owner_name,
    ADD CONSTRAINT saved_view_owner_page_name UNIQUE (owner, page, name);

ALTER TABLE shared_view
    ADD COLUMN page text NOT NULL DEFAULT 'search',
    ADD CONSTRAINT shared_view_page CHECK (page IN ('search', 'jobs')),
    DROP CONSTRAINT shared_view_name_scope,
    ADD CONSTRAINT shared_view_page_name_scope UNIQUE (page, name, scope_engine_id, scope_tenant_id);
