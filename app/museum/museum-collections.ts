/**
 * Universal Museum collection taxonomy.
 *
 * These are planned collection areas, not assertions that galleries or exhibits
 * are already available. Promotion to preview/live requires curatorial content,
 * provenance, rights review, accessibility and release acceptance.
 */
export const museumCollections = [
  { id: "natural-history", name: "Natural History", description: "Life on Earth, fossils, biodiversity, evolution and natural environments.", status: "planned" as const },
  { id: "earth-environment", name: "Earth & Environment", description: "Geology, climate, weather, ecosystems, soils and planetary processes.", status: "planned" as const },
  { id: "animals-biodiversity", name: "Animals & Biodiversity", description: "Zoology, botany, ecology, species diversity and conservation.", status: "planned" as const },
  { id: "gems-minerals", name: "Gems & Minerals", description: "Minerals, crystals, gemstones, rocks and geological processes.", status: "planned" as const },
  { id: "human-history-archaeology", name: "Human History & Archaeology", description: "Prehistory, archaeology, civilizations and global histories.", status: "planned" as const },
  { id: "world-cultures-heritage", name: "World Cultures & Heritage", description: "Cultures, Indigenous heritage, traditions, material culture and living heritage.", status: "planned" as const },
  { id: "arts-design", name: "Arts & Design", description: "Fine art, visual culture, craft, architecture, fashion and design.", status: "planned" as const },
  { id: "music-performance", name: "Music & Performance", description: "Music, instruments, dance, theatre, opera and performance traditions.", status: "planned" as const },
  { id: "literature-languages", name: "Literature & Languages", description: "Literature, poetry, storytelling, linguistics and writing systems.", status: "planned" as const },
  { id: "philosophy-religion", name: "Philosophy & Religion", description: "Philosophy, ethics, world religions, mythology and intellectual history.", status: "planned" as const },
  { id: "science-physics", name: "Science & Physics", description: "Physics, scientific discovery, experiments and the history of science.", status: "planned" as const },
  { id: "chemistry-materials", name: "Chemistry & Materials", description: "Chemistry, materials science, polymers, metals and molecular structures.", status: "planned" as const },
  { id: "mathematics-computing", name: "Mathematics & Computing", description: "Mathematics, logic, statistics, computing and information theory.", status: "planned" as const },
  { id: "astronomy-spaceflight", name: "Astronomy & Spaceflight", description: "Astronomy, planetary science, spacecraft and human space exploration.", status: "planned" as const },
  { id: "medicine-health", name: "Medicine & Health", description: "Anatomy, physiology, medicine, public health and biomedical science.", status: "planned" as const },
  { id: "engineering-technology", name: "Engineering & Technology", description: "Engineering disciplines, robotics, computing, inventions and technology.", status: "planned" as const },
  { id: "architecture-cities", name: "Architecture & Cities", description: "Buildings, urban history, infrastructure, planning and built heritage.", status: "planned" as const },
  { id: "agriculture-food", name: "Agriculture & Food", description: "Agriculture, food systems, culinary heritage and domestication.", status: "planned" as const },
  { id: "oceans-maritime", name: "Oceans & Maritime History", description: "Marine science, ocean life, ships, navigation and maritime cultures.", status: "planned" as const },
  { id: "transportation-industry", name: "Transportation & Industry", description: "Aviation, rail, road transport, industrial history and manufacturing.", status: "planned" as const },
  { id: "sports-games", name: "Sports & Games", description: "Sport, recreation, games, movement and human performance.", status: "planned" as const },
  { id: "social-sciences-economics", name: "Social Sciences & Economics", description: "Anthropology, sociology, psychology, economics and society.", status: "planned" as const },
  { id: "law-civic-life", name: "Law & Civic Life", description: "Law, governance, civic institutions, rights and public life.", status: "planned" as const },
  { id: "archives-libraries", name: "Archives & Libraries", description: "Primary sources, manuscripts, books, records and digital preservation.", status: "planned" as const },
  { id: "living-heritage-oral-histories", name: "Living Heritage & Oral Histories", description: "Oral histories, community memory, languages and living traditions.", status: "planned" as const },
  { id: "interactive-learning-labs", name: "Interactive Learning Labs", description: "Hands-on activities, demonstrations and reproducible experiments.", status: "planned" as const },
  { id: "temporary-community-exhibitions", name: "Temporary & Community Exhibitions", description: "Rotating exhibitions, community-curated collections and contemporary culture.", status: "planned" as const },
] as const;

export type MuseumCollection = (typeof museumCollections)[number];
