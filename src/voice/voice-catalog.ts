export const LIVE_VOICE_CATALOG = [
  { id: "aabha", label: "Aabha", language: "English", region: "India" },
  { id: "alloy", label: "Alloy", language: "English", region: "Not specified" },
  { id: "ash", label: "Ash", language: "English", region: "Not specified" },
  { id: "bailin", label: "Bailin", language: "Mandarin Chinese", region: "Not specified" },
  { id: "ballad", label: "Ballad", language: "English", region: "Not specified" },
  { id: "beacon", label: "Beacon", language: "English", region: "Filipino" },
  { id: "bossa", label: "Bossa", language: "Portuguese", region: "Brazil" },
  { id: "brise", label: "Brise", language: "French", region: "Not specified" },
  { id: "calandria", label: "Calandria", language: "Spanish", region: "Argentina" },
  { id: "cedar", label: "Cedar", language: "English", region: "Not specified" },
  { id: "cinder", label: "Cinder", language: "English", region: "Southern United States" },
  { id: "compas", label: "Compás", language: "Spanish", region: "Argentina" },
  { id: "coral", label: "Coral", language: "English", region: "Not specified" },
  { id: "delta", label: "Delta", language: "English", region: "Southern United States" },
  { id: "destello", label: "Destello", language: "Spanish", region: "Mexico" },
  { id: "echo", label: "Echo", language: "English", region: "Not specified" },
  { id: "flitz", label: "Flitz", language: "German", region: "Not specified" },
  { id: "gleam", label: "Gleam", language: "English", region: "North America" },
  { id: "halo", label: "Halo", language: "English", region: "United Kingdom" },
  { id: "harema", label: "Harema", language: "Japanese", region: "Not specified" },
  { id: "hornero", label: "Hornero", language: "Spanish", region: "Argentina" },
  { id: "juni", label: "Juni", language: "German", region: "Not specified" },
  { id: "lino", label: "Lino", language: "Spanish", region: "Spain" },
  { id: "luciernaga", label: "Luciérnaga", language: "Spanish", region: "Mexico" },
  { id: "marin", label: "Marin", language: "English", region: "Not specified" },
  { id: "meridian", label: "Meridian", language: "English", region: "North America" },
  { id: "nader", label: "Nader", language: "Arabic", region: "Egypt" },
  { id: "nira", label: "Nira", language: "Hindi", region: "Not specified" },
  { id: "noeul", label: "Noeul", language: "Korean", region: "Not specified" },
  { id: "nuri", label: "Nuri", language: "German", region: "Not specified" },
  { id: "orkun", label: "Orkun", language: "Turkish", region: "Not specified" },
  { id: "pearl", label: "Pearl", language: "English", region: "Australia" },
  { id: "quartz", label: "Quartz", language: "English", region: "Australia" },
  { id: "ripple", label: "Ripple", language: "English", region: "Australia" },
  { id: "sage", label: "Sage", language: "English", region: "Not specified" },
  { id: "sandeul", label: "Sandeul", language: "Korean", region: "Not specified" },
  { id: "senda", label: "Senda", language: "Spanish", region: "Spain" },
  { id: "shida", label: "Shida", language: "Japanese", region: "Not specified" },
  { id: "shimmer", label: "Shimmer", language: "English", region: "Not specified" },
  { id: "sillage", label: "Sillage", language: "French", region: "Not specified" },
  { id: "stone", label: "Stone", language: "English", region: "Ireland" },
  { id: "tanyang", label: "Tanyang", language: "Mandarin Chinese", region: "Not specified" },
  { id: "tempo", label: "Tempo", language: "Portuguese", region: "Brazil" },
  { id: "verse", label: "Verse", language: "English", region: "Not specified" },
  { id: "vesper", label: "Vesper", language: "English", region: "United Kingdom" },
  { id: "willow", label: "Willow", language: "English", region: "Ireland" },
  { id: "yaz", label: "Yaz", language: "Turkish", region: "Not specified" },
  { id: "yomna", label: "Yomna", language: "Arabic", region: "Egypt" },
] as const;

export type LiveVoiceId = typeof LIVE_VOICE_CATALOG[number]["id"];

const LIVE_VOICE_IDS: ReadonlySet<string> = new Set(
  LIVE_VOICE_CATALOG.map((voice) => voice.id),
);

export function isLiveVoiceId(value: unknown): value is LiveVoiceId {
  return typeof value === "string" && LIVE_VOICE_IDS.has(value);
}

export function getLiveVoice(voiceId: LiveVoiceId) {
  return LIVE_VOICE_CATALOG.find((voice) => voice.id === voiceId) ?? LIVE_VOICE_CATALOG[0]!;
}
