// Time zones for the shop. The zone comes from the shop's country (Shop profile), or from a zone typed there.
// Used by the browser and by the server, so it has no browser-only calls.

// [ISO code, country name, main time zone]. Countries with several zones use the zone of their capital or largest city;
// the shop can type another zone in Shop profile.
export const COUNTRIES = [
  ["AF", "Afghanistan", "Asia/Kabul"], ["AL", "Albania", "Europe/Tirane"], ["DZ", "Algeria", "Africa/Algiers"],
  ["AD", "Andorra", "Europe/Andorra"], ["AO", "Angola", "Africa/Luanda"], ["AR", "Argentina", "America/Argentina/Buenos_Aires"],
  ["AM", "Armenia", "Asia/Yerevan"], ["AU", "Australia", "Australia/Sydney"], ["AT", "Austria", "Europe/Vienna"],
  ["AZ", "Azerbaijan", "Asia/Baku"], ["BH", "Bahrain", "Asia/Bahrain"], ["BD", "Bangladesh", "Asia/Dhaka"],
  ["BY", "Belarus", "Europe/Minsk"], ["BE", "Belgium", "Europe/Brussels"], ["BJ", "Benin", "Africa/Porto-Novo"],
  ["BO", "Bolivia", "America/La_Paz"], ["BA", "Bosnia and Herzegovina", "Europe/Sarajevo"], ["BW", "Botswana", "Africa/Gaborone"],
  ["BR", "Brazil", "America/Sao_Paulo"], ["BN", "Brunei", "Asia/Brunei"], ["BG", "Bulgaria", "Europe/Sofia"],
  ["BF", "Burkina Faso", "Africa/Ouagadougou"], ["BI", "Burundi", "Africa/Bujumbura"], ["KH", "Cambodia", "Asia/Phnom_Penh"],
  ["CM", "Cameroon", "Africa/Douala"], ["CA", "Canada", "America/Toronto"], ["CV", "Cape Verde", "Atlantic/Cape_Verde"],
  ["CF", "Central African Republic", "Africa/Bangui"], ["TD", "Chad", "Africa/Ndjamena"], ["CL", "Chile", "America/Santiago"],
  ["CN", "China", "Asia/Shanghai"], ["CO", "Colombia", "America/Bogota"], ["KM", "Comoros", "Indian/Comoro"],
  ["CG", "Congo", "Africa/Brazzaville"], ["CD", "DR Congo", "Africa/Kinshasa"], ["CR", "Costa Rica", "America/Costa_Rica"],
  ["CI", "Côte d'Ivoire", "Africa/Abidjan"], ["HR", "Croatia", "Europe/Zagreb"], ["CU", "Cuba", "America/Havana"],
  ["CY", "Cyprus", "Asia/Nicosia"], ["CZ", "Czechia", "Europe/Prague"], ["DK", "Denmark", "Europe/Copenhagen"],
  ["DJ", "Djibouti", "Africa/Djibouti"], ["DO", "Dominican Republic", "America/Santo_Domingo"], ["EC", "Ecuador", "America/Guayaquil"],
  ["EG", "Egypt", "Africa/Cairo"], ["SV", "El Salvador", "America/El_Salvador"], ["GQ", "Equatorial Guinea", "Africa/Malabo"],
  ["ER", "Eritrea", "Africa/Asmara"], ["EE", "Estonia", "Europe/Tallinn"], ["SZ", "Eswatini", "Africa/Mbabane"],
  ["ET", "Ethiopia", "Africa/Addis_Ababa"], ["FJ", "Fiji", "Pacific/Fiji"], ["FI", "Finland", "Europe/Helsinki"],
  ["FR", "France", "Europe/Paris"], ["GA", "Gabon", "Africa/Libreville"], ["GM", "Gambia", "Africa/Banjul"],
  ["GE", "Georgia", "Asia/Tbilisi"], ["DE", "Germany", "Europe/Berlin"], ["GH", "Ghana", "Africa/Accra"],
  ["GR", "Greece", "Europe/Athens"], ["GT", "Guatemala", "America/Guatemala"], ["GN", "Guinea", "Africa/Conakry"],
  ["GY", "Guyana", "America/Guyana"], ["HT", "Haiti", "America/Port-au-Prince"], ["HN", "Honduras", "America/Tegucigalpa"],
  ["HK", "Hong Kong", "Asia/Hong_Kong"], ["HU", "Hungary", "Europe/Budapest"], ["IS", "Iceland", "Atlantic/Reykjavik"],
  ["IN", "India", "Asia/Kolkata"], ["ID", "Indonesia", "Asia/Jakarta"], ["IR", "Iran", "Asia/Tehran"],
  ["IQ", "Iraq", "Asia/Baghdad"], ["IE", "Ireland", "Europe/Dublin"], ["IL", "Israel", "Asia/Jerusalem"],
  ["IT", "Italy", "Europe/Rome"], ["JM", "Jamaica", "America/Jamaica"], ["JP", "Japan", "Asia/Tokyo"],
  ["JO", "Jordan", "Asia/Amman"], ["KZ", "Kazakhstan", "Asia/Almaty"], ["KE", "Kenya", "Africa/Nairobi"],
  ["KW", "Kuwait", "Asia/Kuwait"], ["KG", "Kyrgyzstan", "Asia/Bishkek"], ["LA", "Laos", "Asia/Vientiane"],
  ["LV", "Latvia", "Europe/Riga"], ["LB", "Lebanon", "Asia/Beirut"], ["LS", "Lesotho", "Africa/Maseru"],
  ["LR", "Liberia", "Africa/Monrovia"], ["LY", "Libya", "Africa/Tripoli"], ["LT", "Lithuania", "Europe/Vilnius"],
  ["LU", "Luxembourg", "Europe/Luxembourg"], ["MG", "Madagascar", "Indian/Antananarivo"], ["MW", "Malawi", "Africa/Blantyre"],
  ["MY", "Malaysia", "Asia/Kuala_Lumpur"], ["MV", "Maldives", "Indian/Maldives"], ["ML", "Mali", "Africa/Bamako"],
  ["MT", "Malta", "Europe/Malta"], ["MR", "Mauritania", "Africa/Nouakchott"], ["MU", "Mauritius", "Indian/Mauritius"],
  ["MX", "Mexico", "America/Mexico_City"], ["MD", "Moldova", "Europe/Chisinau"], ["MN", "Mongolia", "Asia/Ulaanbaatar"],
  ["ME", "Montenegro", "Europe/Podgorica"], ["MA", "Morocco", "Africa/Casablanca"], ["MZ", "Mozambique", "Africa/Maputo"],
  ["MM", "Myanmar", "Asia/Yangon"], ["NA", "Namibia", "Africa/Windhoek"], ["NP", "Nepal", "Asia/Kathmandu"],
  ["NL", "Netherlands", "Europe/Amsterdam"], ["NZ", "New Zealand", "Pacific/Auckland"], ["NI", "Nicaragua", "America/Managua"],
  ["NE", "Niger", "Africa/Niamey"], ["NG", "Nigeria", "Africa/Lagos"], ["KP", "North Korea", "Asia/Pyongyang"],
  ["MK", "North Macedonia", "Europe/Skopje"], ["NO", "Norway", "Europe/Oslo"], ["OM", "Oman", "Asia/Muscat"],
  ["PK", "Pakistan", "Asia/Karachi"], ["PA", "Panama", "America/Panama"], ["PG", "Papua New Guinea", "Pacific/Port_Moresby"],
  ["PY", "Paraguay", "America/Asuncion"], ["PE", "Peru", "America/Lima"], ["PH", "Philippines", "Asia/Manila"],
  ["PL", "Poland", "Europe/Warsaw"], ["PT", "Portugal", "Europe/Lisbon"], ["PR", "Puerto Rico", "America/Puerto_Rico"],
  ["QA", "Qatar", "Asia/Qatar"], ["RO", "Romania", "Europe/Bucharest"], ["RU", "Russia", "Europe/Moscow"],
  ["RW", "Rwanda", "Africa/Kigali"], ["SA", "Saudi Arabia", "Asia/Riyadh"], ["SN", "Senegal", "Africa/Dakar"],
  ["RS", "Serbia", "Europe/Belgrade"], ["SL", "Sierra Leone", "Africa/Freetown"], ["SG", "Singapore", "Asia/Singapore"],
  ["SK", "Slovakia", "Europe/Bratislava"], ["SI", "Slovenia", "Europe/Ljubljana"], ["SO", "Somalia", "Africa/Mogadishu"],
  ["ZA", "South Africa", "Africa/Johannesburg"], ["KR", "South Korea", "Asia/Seoul"], ["SS", "South Sudan", "Africa/Juba"],
  ["ES", "Spain", "Europe/Madrid"], ["LK", "Sri Lanka", "Asia/Colombo"], ["SD", "Sudan", "Africa/Khartoum"],
  ["SE", "Sweden", "Europe/Stockholm"], ["CH", "Switzerland", "Europe/Zurich"], ["SY", "Syria", "Asia/Damascus"],
  ["TW", "Taiwan", "Asia/Taipei"], ["TJ", "Tajikistan", "Asia/Dushanbe"], ["TZ", "Tanzania", "Africa/Dar_es_Salaam"],
  ["TH", "Thailand", "Asia/Bangkok"], ["TG", "Togo", "Africa/Lome"], ["TT", "Trinidad and Tobago", "America/Port_of_Spain"],
  ["TN", "Tunisia", "Africa/Tunis"], ["TR", "Türkiye", "Europe/Istanbul"], ["TM", "Turkmenistan", "Asia/Ashgabat"],
  ["UG", "Uganda", "Africa/Kampala"], ["UA", "Ukraine", "Europe/Kyiv"], ["AE", "United Arab Emirates", "Asia/Dubai"],
  ["GB", "United Kingdom", "Europe/London"], ["US", "United States", "America/New_York"], ["UY", "Uruguay", "America/Montevideo"],
  ["UZ", "Uzbekistan", "Asia/Tashkent"], ["VE", "Venezuela", "America/Caracas"], ["VN", "Vietnam", "Asia/Ho_Chi_Minh"],
  ["YE", "Yemen", "Asia/Aden"], ["ZM", "Zambia", "Africa/Lusaka"], ["ZW", "Zimbabwe", "Africa/Harare"],
];

export const zoneOfCountry = (code) => COUNTRIES.find((c) => c[0] === code)?.[2] || "";

export const validZone = (zone) => {
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; }
};

/** The shop's time zone: the zone typed in Shop profile, else the zone of its country, else the fallback. */
export function shopZone(cfg = {}, fallback = "UTC") {
  if (cfg?.timezone && validZone(cfg.timezone)) return cfg.timezone;
  const fromCountry = zoneOfCountry(cfg?.country);
  return fromCountry && validZone(fromCountry) ? fromCountry : fallback;
}

const part = (now, zone, opts) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", ...opts })
  .formatToParts(now).reduce((o, p) => ({ ...o, [p.type]: p.value }), {});

/** The calendar date in a zone, as "2026-12-14". */
export function dateIn(now, zone) {
  const p = part(now, zone, { year: "numeric", month: "2-digit", day: "2-digit" });
  return `${p.year}-${p.month}-${p.day}`;
}

/** Minutes since midnight in a zone. */
export function minutesIn(now, zone) {
  const p = part(now, zone, { hour: "2-digit", minute: "2-digit" });
  return Number(p.hour) * 60 + Number(p.minute);
}

/** "2026-12-14 04:20" in a zone. */
export function stampIn(now, zone) {
  const m = minutesIn(now, zone);
  return `${dateIn(now, zone)} ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Adds days to a "2026-12-14" date. */
export function shiftISO(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
