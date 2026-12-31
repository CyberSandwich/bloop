-- The page's space in the library is the owner's draft of their public page; the public_* rows stay what was confirmed.
-- Every new column is NULL or 0 for the rows there are, which is what they are now. Additive only (ADR 0012). A Worker from
-- before this reads past the columns: the rows of the page then show in their owner's own library, and to nobody else.

-- NULL: the library. 'page': the draft. 'picture': the page's own picture, in no list. 'replaced': on the page another
-- file took this one's place (`replaced_by`), and visitors keep this one until the draft is confirmed; in no list.
-- A row in a folder has its folder's space; at the top it says itself where it lies.
ALTER TABLE library_folder ADD COLUMN space TEXT;
ALTER TABLE library_file ADD COLUMN space TEXT;
ALTER TABLE library_link ADD COLUMN space TEXT;
ALTER TABLE upload ADD COLUMN space TEXT;
-- For the nightly look at pictures nobody chose.
CREATE INDEX IF NOT EXISTS idx_lib_picture ON library_file(created_at) WHERE space = 'picture';
ALTER TABLE library_file ADD COLUMN replaced_by TEXT;
ALTER TABLE library_link ADD COLUMN replaced_by TEXT;
-- Which face a module file shows, where one kind has several (a clock, a quiz), written by the check on upload.
ALTER TABLE library_file ADD COLUMN face TEXT;

-- draft_*: NULL is as confirmed; '' in draft_picture is no picture, else the id of its file. draft_rev rises in every
-- batch that changes a row of the space 'page' or these words, as max(draft_rev + 1, now). downloads: visitors may have
-- the PDF and the words of decks and documents. It is the only answer: `pdf` and `text` of public_item stay for a Worker
-- from before this, which lets neither out where they are NULL, and are neither read nor written.
ALTER TABLE public_page ADD COLUMN draft_title TEXT;
ALTER TABLE public_page ADD COLUMN draft_about TEXT;
ALTER TABLE public_page ADD COLUMN draft_picture TEXT;
ALTER TABLE public_page ADD COLUMN draft_rev INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public_page ADD COLUMN downloads INTEGER NOT NULL DEFAULT 0;

-- A section is a folder of the page as it was confirmed: parent_id is another section, folder_id the library's folder.
ALTER TABLE public_section ADD COLUMN parent_id TEXT;
ALTER TABLE public_section ADD COLUMN folder_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_public_section_folder ON public_section(folder_id) WHERE folder_id IS NOT NULL;
