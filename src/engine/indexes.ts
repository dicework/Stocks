/**
 * The stock market indexes the search field knows, such as the S&P 500 and the DAX.
 *
 * Kept by hand, because the data source's own search leaves out the Nasdaq 100, the Nasdaq
 * Composite and the FTSE 100, calls the Russell 2000 "US Small Cap 2000", and knows no size
 * to put the important ones first. Every chart code was checked against the live data
 * source on 2026-12-31. The best known come first: that is the order of the results.
 *
 * Search only. No list, score or signal reads this file.
 */

import type { Named } from "../core/search.ts";

export interface MarketIndex extends Named {
  /** What TradingView's chart is opened with. */
  chart: string;
  /** The country or area it is about. */
  place: string;
  /** What it measures, in one plain sentence. */
  about: string;
  /** Other names people and brokers use for it. */
  also: readonly string[];
}

const index = (symbol: string, chart: string, name: string, place: string, about: string, ...also: string[]): MarketIndex => ({ symbol, chart, name, place, about, also });

export const INDEXES: readonly MarketIndex[] = [
  index("SPX", "SP:SPX", "S&P 500", "US", "About 500 of the largest US companies. The usual measure of the US market.", "SP500", "US500", "SNP500"),
  index("NDX", "NASDAQ:NDX", "Nasdaq 100", "US", "100 of the largest companies on the Nasdaq exchange, without banks and other financial companies.", "NAS100", "US100", "USTEC", "US Tech 100"),
  index("DJI", "DJ:DJI", "Dow Jones Industrial Average", "US", "30 large, well-known US companies.", "US30", "DJ30", "DJIA", "Wall Street 30"),
  index("IXIC", "NASDAQ:IXIC", "Nasdaq Composite", "US", "Nearly every share on the Nasdaq exchange.", "Nasdaq"),
  index("RUT", "TVC:RUT", "Russell 2000", "US", "About 2,000 smaller US companies.", "US2000", "US Small Cap 2000"),
  index("VIX", "CBOE:VIX", "CBOE Volatility Index", "US", "How much the S&P 500 is expected to move in the next 30 days. It usually jumps when investors are afraid.", "Volatility Index", "Fear Index"),
  index("DAX", "XETR:DAX", "DAX", "Germany", "40 of the largest companies listed in Germany.", "DAX 40", "GER40", "DE40", "Germany 40"),
  index("UKX", "FTSE:UKX", "FTSE 100", "United Kingdom", "100 of the largest companies listed in London.", "UK100", "Footsie"),
  index("SX5E", "STOXX:SX5E", "Euro Stoxx 50", "Euro area", "50 large companies of the euro area.", "EU50", "EUSTX50", "Stoxx 50", "Europe 50"),
  index("NI225", "TVC:NI225", "Nikkei 225", "Japan", "225 large companies listed in Tokyo.", "JP225", "JPN225", "Japan 225"),
  index("HSI", "HSI:HSI", "Hang Seng", "Hong Kong", "The largest companies listed in Hong Kong.", "HK50", "Hong Kong 50"),
  index("CAC40", "EURONEXT:PX1", "CAC 40", "France", "40 of the largest companies listed in Paris.", "FRA40", "FR40", "PX1", "France 40"),
  index("SXXP", "STOXX:SXXP", "Stoxx Europe 600", "Europe", "600 large, medium and small European companies.", "Stoxx 600", "Europe 600"),
  index("SOX", "NASDAQ:SOX", "PHLX Semiconductor", "US", "30 of the largest computer chip companies traded in the US.", "Philadelphia Semiconductor", "Semiconductor Index", "Chip Index"),
  index("DXY", "TVC:DXY", "US Dollar Index", "US", "The US dollar against six other currencies, mostly the euro.", "Dollar Index", "USDX"),

  index("OEX", "SP:OEX", "S&P 100", "US", "About 100 of the very largest US companies."),
  index("MID", "SP:MID", "S&P 400", "US", "About 400 medium-sized US companies.", "S&P MidCap 400", "SP400"),
  index("SP600", "SP:SP600", "S&P 600", "US", "About 600 smaller US companies.", "S&P SmallCap 600"),
  index("RUI", "TVC:RUI", "Russell 1000", "US", "About 1,000 of the largest US companies."),
  index("RUA", "TVC:RUA", "Russell 3000", "US", "About 3,000 US companies, nearly the whole US market."),
  index("DJT", "DJ:DJT", "Dow Jones Transportation Average", "US", "20 US transport companies, such as airlines, railways and truckers.", "Transportation Index"),
  index("DJU", "DJ:DJU", "Dow Jones Utility Average", "US", "15 US utilities, such as power and gas companies.", "Utilities Index"),
  index("NYA", "NYSE:NYA", "NYSE Composite", "US", "Nearly every share on the New York Stock Exchange, foreign companies included.", "New York Stock Exchange Index"),
  index("BKX", "NASDAQ:BKX", "KBW Nasdaq Bank", "US", "The large US banks.", "Bank Index"),

  index("SMI", "SIX:SMI", "Swiss Market Index", "Switzerland", "20 of the largest companies listed in Switzerland.", "SWI20", "CH20"),
  index("IBEX", "BME:IBC", "IBEX 35", "Spain", "35 of the most traded companies listed in Spain.", "ES35", "ESP35", "SPA35", "Spain 35"),
  index("FTMIB", "INDEX:FTSEMIB", "FTSE MIB", "Italy", "40 of the largest companies listed in Milan.", "MIB", "IT40", "ITA40", "Italy 40"),
  index("AEX", "EURONEXT:AEX", "AEX", "Netherlands", "The largest companies listed in Amsterdam.", "NL25", "Amsterdam Index"),
  index("MDAX", "XETR:MDAX", "MDAX", "Germany", "50 medium-sized companies listed in Germany."),
  index("TECDAX", "XETR:TDXP", "TecDAX", "Germany", "30 technology companies listed in Germany."),
  index("MCX", "FTSE:MCX", "FTSE 250", "United Kingdom", "The 250 companies that come after the FTSE 100 by size.", "UK250"),
  index("BEL20", "EURONEXT:BEL20", "BEL 20", "Belgium", "About 20 of the largest companies listed in Brussels."),
  index("PSI", "EURONEXT:PSI20", "PSI", "Portugal", "The largest companies listed in Lisbon.", "PSI 20"),
  index("ISEQ", "EURONEXT:ISEQ", "ISEQ All Share", "Ireland", "The companies listed in Dublin.", "Irish Index"),
  index("OMXS30", "OMXSTO:OMXS30", "OMX Stockholm 30", "Sweden", "The 30 most traded shares in Stockholm.", "Stockholm 30"),
  index("OMXC25", "OMXCOP:OMXC25", "OMX Copenhagen 25", "Denmark", "25 of the largest and most traded shares in Copenhagen.", "Copenhagen 25"),
  index("OMXH25", "OMXHEX:OMXH25", "OMX Helsinki 25", "Finland", "The 25 most traded shares in Helsinki.", "Helsinki 25"),
  index("OSEBX", "OSL:OSEBX", "Oslo Benchmark", "Norway", "The main shares listed in Oslo."),
  index("WIG20", "GPW:WIG20", "WIG 20", "Poland", "20 large companies listed in Warsaw.", "Warsaw Index"),
  index("ATX", "VIE:ATX", "Austrian Traded Index", "Austria", "20 of the largest companies listed in Vienna.", "Vienna Index"),
  index("ATHEX", "ATHEX:GD", "Athens Composite", "Greece", "The main shares listed in Athens."),
  index("BUX", "BET:BUX", "Budapest Stock Exchange Index", "Hungary", "The main shares listed in Budapest."),
  index("BET", "BVB:BET", "Bucharest Exchange Trading Index", "Romania", "The most traded shares in Bucharest."),
  index("BELEX15", "BELEX:BELEX15", "BELEX 15", "Serbia", "The most traded shares in Belgrade.", "Belgrade Index"),
  index("XU100", "BIST:XU100", "BIST 100", "Turkey", "100 of the largest companies listed in Istanbul.", "Istanbul Index"),

  index("SSEC", "SSE:000001", "Shanghai Composite", "China", "The shares listed in Shanghai.", "SSE Composite"),
  index("CSI300", "SSE:000300", "CSI 300", "China", "300 of the largest companies listed in Shanghai and Shenzhen.", "China 300"),
  index("SZSE", "SZSE:399001", "Shenzhen Component", "China", "500 large companies listed in Shenzhen."),
  index("HSTECH", "HSI:HSTECH", "Hang Seng Tech", "Hong Kong", "30 technology companies listed in Hong Kong."),
  index("HSCEI", "HSI:HSCEI", "Hang Seng China Enterprises", "Hong Kong", "50 large companies from mainland China listed in Hong Kong.", "China Enterprises"),
  index("TOPIX", "TSE:TOPIX", "TOPIX", "Japan", "Companies listed in Tokyo, many more than the Nikkei 225 holds.", "Tokyo Index"),
  index("NIFTY", "NSE:NIFTY", "Nifty 50", "India", "50 of the largest companies listed in India."),
  index("SENSEX", "BSE:SENSEX", "BSE Sensex", "India", "30 large companies listed in Mumbai."),
  index("KOSPI", "KRX:KOSPI", "KOSPI Composite", "South Korea", "The companies on South Korea's main stock market.", "Korea Index"),
  index("KOSDAQ", "KRX:KOSDAQ", "KOSDAQ Composite", "South Korea", "The smaller and technology companies listed in South Korea."),
  index("TAIEX", "TWSE:IX0001", "Taiwan Weighted", "Taiwan", "The companies on Taiwan's main stock market."),
  index("STI", "TVC:STI", "Straits Times Index", "Singapore", "30 of the largest companies listed in Singapore.", "Singapore 30"),
  index("XJO", "SP:XJO", "S&P/ASX 200", "Australia", "200 of the largest companies listed in Australia.", "ASX 200", "AUS200", "AU200"),
  index("NZ50G", "NZX:NZ50G", "S&P/NZX 50", "New Zealand", "50 of the largest companies listed in New Zealand.", "NZX 50"),
  index("JCI", "IDX:COMPOSITE", "Jakarta Composite", "Indonesia", "The shares listed in Jakarta.", "IDX Composite"),
  index("SET", "SET:SET", "SET Index", "Thailand", "The shares listed in Bangkok.", "Bangkok Index"),
  index("KLCI", "FTSEMYX:FBMKLCI", "FTSE Bursa Malaysia KLCI", "Malaysia", "30 of the largest companies listed in Malaysia.", "Kuala Lumpur Index"),

  index("TSX", "TSX:TSX", "S&P/TSX Composite", "Canada", "The larger companies listed in Toronto.", "Toronto Index", "TSX Composite"),
  index("IBOV", "BMFBOVESPA:IBOV", "Bovespa", "Brazil", "The most traded shares in Brazil.", "Ibovespa"),
  index("IPC", "BMV:ME", "S&P/BMV IPC", "Mexico", "35 of the largest and most traded companies listed in Mexico."),
  index("TA35", "TASE:TA35", "Tel Aviv 35", "Israel", "35 of the largest companies listed in Tel Aviv."),
  index("TASI", "TADAWUL:TASI", "Tadawul All Share", "Saudi Arabia", "The shares listed in Saudi Arabia."),
  index("DFMGI", "DFM:DFMGI", "Dubai General Index", "United Arab Emirates", "The main shares listed in Dubai."),
  index("EGX30", "EGX:EGX30", "EGX 30", "Egypt", "The 30 most traded companies listed in Egypt."),
  index("J200", "JSE:J200", "FTSE/JSE Top 40", "South Africa", "40 of the largest companies listed in Johannesburg.", "SA40", "JSE Top 40", "South Africa 40"),
];
