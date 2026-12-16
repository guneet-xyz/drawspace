CREATE INDEX IF NOT EXISTS favorites_user_idx ON favorites(user_id, drawing_id);
CREATE INDEX IF NOT EXISTS drawings_workspace_title_idx ON drawings(workspace_id, lower(title), title, id);
