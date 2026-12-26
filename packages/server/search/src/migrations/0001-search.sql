CREATE TABLE search_marks (
  session_id TEXT PRIMARY KEY,
  upto INTEGER NOT NULL
) STRICT;

CREATE TABLE search_texts (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'claude')),
  body TEXT NOT NULL
) STRICT;

CREATE UNIQUE INDEX search_texts_seq ON search_texts(session_id, seq);

CREATE VIRTUAL TABLE search_words USING fts5(
  words, content = '', contentless_delete = 1, detail = 'none', prefix = '2 3 4 5 6 7 8 9 10 11 12',
  tokenize = "unicode61 remove_diacritics 0 categories 'L* N* M* Co' tokenchars '@'"
);

CREATE TRIGGER search_texts_gone AFTER DELETE ON search_texts BEGIN
  DELETE FROM search_words WHERE rowid = old.id;
END;
