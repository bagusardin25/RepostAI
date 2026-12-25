import { json } from "../lib/http.js";
import { listSounds } from "../pipeline/edit/sounds.js";

// GET /api/sounds: every sound an edit may use, with its licence.
export async function GET() {
  const sounds = await listSounds();
  return json({
    sounds: sounds.map((sound) => ({
      id: sound.id,
      origin: sound.origin,
      what: sound.what,
      licence: sound.licence,
      attributionRequired: Boolean(sound.attributionRequired),
      author: sound.author ?? "",
      source: sound.source ?? null,
    })),
  });
}
