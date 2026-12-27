/**
 * The themes the Trends tab follows, and the companies in each.
 *
 * Kept by hand, because the market data only knows broad industries: "Semiconductors"
 * holds memory makers and AI chip designers alike. Every ticker was checked against
 * the live data source on 2026-12-23. A company is in one theme only, the one its
 * business leans on most, so nothing is counted twice.
 *
 * To follow another company, add its exchange and ticker to a theme. One that the data
 * source does not know is reported by the scan, not silently skipped.
 */

export type ThemeId = "memory" | "ai-chips" | "robotics" | "power-grid" | "cybersecurity" | "space-defence" | "biotech" | "quantum";

export interface Theme {
  id: ThemeId;
  name: string;
  /** What the theme is, in one plain sentence. */
  about: string;
  /** Exchange-qualified tickers, as the data source names them. */
  symbols: readonly string[];
}

const on = (exchange: string, tickers: string): string[] => tickers.split(" ").map((t) => `${exchange}:${t}`);

export const THEMES: readonly Theme[] = [
  {
    id: "memory",
    name: "Memory and storage",
    about: "Memory chips, SSDs and hard drives, and the controllers and systems built around them.",
    symbols: [...on("NASDAQ", "MU SNDK WDC STX NTAP RMBS SIMO MRAM PENG"), ...on("NYSE", "P")],
  },
  {
    id: "ai-chips",
    name: "AI chips",
    about: "Chips that train and run AI, the fast links between them, and the machines that make them.",
    symbols: [
      ...on("NASDAQ", "NVDA AVGO AMD ARM MRVL ALAB CRDO MPWR SMTC LSCC ASML AMAT LRCX KLAC CAMT MTSI SITM NVTS CBRS AEHR INTC LITE AAOI"),
      ...on("NYSE", "TSM ONTO COHR FN"),
    ],
  },
  {
    id: "robotics",
    name: "Robotics",
    about: "Industrial, warehouse, surgical and delivery robots, self-driving systems, and the sensors they need.",
    symbols: [
      ...on("NASDAQ", "ISRG TER SYM ZBRA CGNX NOVT PRCT SERV RR KITT ARBE PDYN AUR TSLA OUST HSAI PONY WRD MBLY SSYS"),
      ...on("NYSE", "ROK OII PATH"),
    ],
  },
  {
    id: "power-grid",
    name: "Power and grid",
    about: "Electricity supply for data centres and everything else: grid equipment, generation, nuclear and storage.",
    symbols: [
      ...on("NYSE", "GEV VRT ETN PWR HUBB NVT BE VST OKLO SMR LEU CCJ FPS GNRC ENS FIX AGX BWXT"),
      ...on("NASDAQ", "POWL AEIS FLNC EOSE NXT CEG TLN NNE INIO ENVX MYRG AMSC"),
    ],
  },
  {
    id: "cybersecurity",
    name: "Cybersecurity",
    about: "Software that protects companies' networks, identities and data.",
    symbols: [...on("NASDAQ", "CRWD PANW ZS FTNT OKTA TENB QLYS VRNS SAIL CHKP NTSK GEN RPD"), ...on("NYSE", "NET S RBRK")],
  },
  {
    id: "space-defence",
    name: "Space and defence",
    about: "Rockets, satellites, drones and defence technology.",
    symbols: [
      ...on("NASDAQ", "RKLB ASTS LUNR KTOS AVAV FLY SPCX ARXS SATL VSAT MRCY PLTR ONDS RCAT AIRO"),
      ...on("NYSE", "RDW PL BKSY SPIR LMT NOC RTX LHX HWM KRMN VOYG LDOS HEI LOAR"),
      ...on("AMEX", "UMAC"),
    ],
  },
  {
    id: "biotech",
    name: "Biotech",
    about: "New medicines, gene editing, genetic testing and AI used to find drugs.",
    symbols: [
      ...on("NASDAQ", "VRTX REGN MRNA CRSP NTLA BEAM RXRX TEM INSM ALNY ARGX EXEL SMMT VKTX ABVX NTRA GH TWST CDNA PACB ILMN SDGR ABSI MDGL ROIV BBIO"),
      ...on("NYSE", "LLY"),
    ],
  },
  {
    id: "quantum",
    name: "Quantum computing",
    about: "Quantum computers, the parts inside them, and encryption built to withstand them.",
    symbols: [...on("NASDAQ", "RGTI QBTS QUBT ARQQ LAES QNT HQ XNDU FORM"), ...on("NYSE", "IONQ IBM INFQ")],
  },
];

export const themeOf = (providerSymbol: string): Theme | null => THEMES.find((t) => t.symbols.includes(providerSymbol)) ?? null;
