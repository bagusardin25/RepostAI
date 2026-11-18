/** Words that are never picked as emphasis keywords: English and Indonesian function words and fillers. */
export const STOP_WORDS = new Set(
  (
    "about above after again against almost already also always among another because before being between both " +
    "could doing during either enough every first from further having here however into itself just least maybe " +
    "might more most much must never next none nothing often once only other others ought over perhaps please " +
    "quite rather really right same shall should since some something sometimes still such than that their theirs " +
    "them then there these they thing things think this those though through thus together under until upon very " +
    "want wanted well were what whatever when where whether which while whom whose will with within without would " +
    "yeah your yours yourself actually basically literally probably anyway gonna wanna kind sort " +
    "adalah akan atau agar antara apa bagi bahwa banyak belum benar beberapa bisa buat dalam dan dari dengan " +
    "hanya harus ini itu jadi jika juga kalau kami kamu karena kita lagi lebih maka mereka namun oleh pada para " +
    "pernah saja sama sangat saya sebagai sebuah sedang sudah supaya tapi tentang tetapi untuk waktu yang " +
    "sekarang semua sering sesuatu terus banget dong sih deh kok nih lalu masih bukan tidak"
  ).split(/\s+/),
);

/**
 * Picks emphasis words from one cue by rule: words containing a digit first (`strong`), then the
 * longest letters-only word of at least 6 characters that is not a stop word (`keyword`).
 * `words` are `{ text }` objects; returns `[{ index, level }]` in cue order, at most `max`.
 */
export function autoKeywords(words, max) {
  if (!max || max < 1) return [];
  const picks = [];
  words.forEach((word, index) => {
    if (/\d/.test(String(word.text ?? ""))) picks.push({ index, level: "strong", rank: 100 });
  });
  const letters = [];
  words.forEach((word, index) => {
    const clean = String(word.text ?? "").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (/\d/.test(clean)) return;
    if (!/^\p{L}+$/u.test(clean)) return;
    if (clean.length < 6) return;
    if (STOP_WORDS.has(clean.toLowerCase())) return;
    letters.push({ index, level: "keyword", rank: clean.length });
  });
  letters.sort((a, b) => b.rank - a.rank || a.index - b.index);
  const chosen = [...picks.slice(0, max)];
  for (const candidate of letters) {
    if (chosen.length >= max) break;
    chosen.push(candidate);
  }
  return chosen
    .map(({ index, level }) => ({ index, level }))
    .sort((a, b) => a.index - b.index);
}
