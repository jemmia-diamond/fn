import { Prisma } from "@prisma-cli";

// Accent-insensitive, word-order-insensitive product search.
//
// The search key and the searched text are both folded to lowercase ASCII
// (accents and the d-stroke removed), the key is split into words, and a product
// matches when every word appears in its searchable text. The database has
// no `unaccent` extension, so the SQL side folds with translate() over an
// explicit Vietnamese character map (both cases, so the result does not
// depend on the database collation's lower()).

const MAX_WORDS = 8;

const VI_ACCENTED =
  "àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ";
const VI_PLAIN =
  "aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd";
const FROM_CHARS = VI_ACCENTED + VI_ACCENTED.toUpperCase();
const TO_CHARS = VI_PLAIN + VI_PLAIN.toUpperCase();

export function foldVietnamese(text) {
  return String(text)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

export function toSearchWords(searchKey) {
  if (!searchKey || typeof searchKey !== "string") return [];
  return foldVietnamese(searchKey)
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, MAX_WORDS);
}

// SQL expression: the folded, lowercase form of `textSql`.
export function foldSql(textSql) {
  return Prisma.sql`lower(translate(normalize(${textSql}, NFC), ${FROM_CHARS}, ${TO_CHARS}))`;
}

// SQL condition: every word appears in `foldedTextSql` (already folded with
// foldSql, so it is computed once per row).
export function allWordsMatchSql(foldedTextSql, words) {
  if (!words.length) return Prisma.sql`FALSE`;
  return Prisma.join(
    words.map((word) => Prisma.sql`${foldedTextSql} LIKE ${`%${word}%`}`),
    " AND "
  );
}
