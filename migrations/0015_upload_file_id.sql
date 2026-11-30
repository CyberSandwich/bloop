-- A staged file is named by its file id (the phone's view carries no upload id), so Add a File looks the upload up by it.
-- Expand only.
CREATE INDEX IF NOT EXISTS idx_upload_file_id ON upload(file_id);
