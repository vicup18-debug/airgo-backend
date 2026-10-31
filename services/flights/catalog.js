// Airports and airlines Airgo knows about. Used for airport search everywhere, and as the network
// the built-in test supplier flies. A real supplier returns its own airlines and flights; the airport
// list stays useful for search and for telling domestic trips from international ones.

const AIRPORTS = [
    // Nigeria
    { code: 'LOS', city: 'Lagos', name: 'Murtala Muhammed International Airport', country: 'NG', lat: 6.5774, lon: 3.3212, hub: true },
    { code: 'ABV', city: 'Abuja', name: 'Nnamdi Azikiwe International Airport', country: 'NG', lat: 9.0068, lon: 7.2632, hub: true },
    { code: 'PHC', city: 'Port Harcourt', name: 'Port Harcourt International Airport', country: 'NG', lat: 5.0155, lon: 6.9496, hub: true },
    { code: 'KAN', city: 'Kano', name: 'Mallam Aminu Kano International Airport', country: 'NG', lat: 12.0476, lon: 8.5246 },
    { code: 'ENU', city: 'Enugu', name: 'Akanu Ibiam International Airport', country: 'NG', lat: 6.4743, lon: 7.5620 },
    { code: 'QOW', city: 'Owerri', name: 'Sam Mbakwe International Cargo Airport', country: 'NG', lat: 5.4271, lon: 7.2060 },
    { code: 'QUO', city: 'Uyo', name: 'Victor Attah International Airport', country: 'NG', lat: 4.8725, lon: 8.0930 },
    { code: 'CBQ', city: 'Calabar', name: 'Margaret Ekpo International Airport', country: 'NG', lat: 4.9760, lon: 8.3472 },
    { code: 'BNI', city: 'Benin City', name: 'Benin Airport', country: 'NG', lat: 6.3170, lon: 5.5995 },
    { code: 'ABB', city: 'Asaba', name: 'Asaba International Airport', country: 'NG', lat: 6.2033, lon: 6.6653 },
    { code: 'KAD', city: 'Kaduna', name: 'Kaduna International Airport', country: 'NG', lat: 10.6960, lon: 7.3201 },
    { code: 'JOS', city: 'Jos', name: 'Yakubu Gowon Airport', country: 'NG', lat: 9.6398, lon: 8.8690 },
    { code: 'ILR', city: 'Ilorin', name: 'Ilorin International Airport', country: 'NG', lat: 8.4402, lon: 4.4939 },
    { code: 'AKR', city: 'Akure', name: 'Akure Airport', country: 'NG', lat: 7.2467, lon: 5.3010 },
    { code: 'MIU', city: 'Maiduguri', name: 'Maiduguri International Airport', country: 'NG', lat: 11.8553, lon: 13.0809 },
    { code: 'SKO', city: 'Sokoto', name: 'Sadiq Abubakar III International Airport', country: 'NG', lat: 12.9163, lon: 5.2072 },
    { code: 'YOL', city: 'Yola', name: 'Yola Airport', country: 'NG', lat: 9.2576, lon: 12.4304 },
    { code: 'WAR', city: 'Warri', name: 'Osubi Airport', country: 'NG', lat: 5.5961, lon: 5.8178 },
    { code: 'IBA', city: 'Ibadan', name: 'Ibadan Airport', country: 'NG', lat: 7.3624, lon: 3.9783 },
    { code: 'GMO', city: 'Gombe', name: 'Gombe Lawanti International Airport', country: 'NG', lat: 10.2983, lon: 10.8964 },
    // Africa
    { code: 'ACC', city: 'Accra', name: 'Kotoka International Airport', country: 'GH', lat: 5.6052, lon: -0.1668 },
    { code: 'DKR', city: 'Dakar', name: 'Blaise Diagne International Airport', country: 'SN', lat: 14.6700, lon: -17.0733 },
    { code: 'ABJ', city: 'Abidjan', name: 'Félix-Houphouët-Boigny International Airport', country: 'CI', lat: 5.2614, lon: -3.9263 },
    { code: 'NBO', city: 'Nairobi', name: 'Jomo Kenyatta International Airport', country: 'KE', lat: -1.3192, lon: 36.9278 },
    { code: 'ADD', city: 'Addis Ababa', name: 'Bole International Airport', country: 'ET', lat: 8.9779, lon: 38.7993 },
    { code: 'JNB', city: 'Johannesburg', name: 'O. R. Tambo International Airport', country: 'ZA', lat: -26.1392, lon: 28.2460 },
    { code: 'CAI', city: 'Cairo', name: 'Cairo International Airport', country: 'EG', lat: 30.1219, lon: 31.4056 },
    { code: 'CMN', city: 'Casablanca', name: 'Mohammed V International Airport', country: 'MA', lat: 33.3675, lon: -7.5898 },
    { code: 'KGL', city: 'Kigali', name: 'Kigali International Airport', country: 'RW', lat: -1.9686, lon: 30.1395 },
    { code: 'DLA', city: 'Douala', name: 'Douala International Airport', country: 'CM', lat: 4.0061, lon: 9.7195 },
    // Middle East, Europe, Americas, Asia
    { code: 'DXB', city: 'Dubai', name: 'Dubai International Airport', country: 'AE', lat: 25.2532, lon: 55.3657 },
    { code: 'AUH', city: 'Abu Dhabi', name: 'Zayed International Airport', country: 'AE', lat: 24.4330, lon: 54.6511 },
    { code: 'DOH', city: 'Doha', name: 'Hamad International Airport', country: 'QA', lat: 25.2731, lon: 51.6081 },
    { code: 'JED', city: 'Jeddah', name: 'King Abdulaziz International Airport', country: 'SA', lat: 21.6796, lon: 39.1565 },
    { code: 'IST', city: 'Istanbul', name: 'Istanbul Airport', country: 'TR', lat: 41.2753, lon: 28.7519 },
    { code: 'LHR', city: 'London', name: 'Heathrow Airport', country: 'GB', lat: 51.4700, lon: -0.4543 },
    { code: 'LGW', city: 'London', name: 'Gatwick Airport', country: 'GB', lat: 51.1537, lon: -0.1821 },
    { code: 'MAN', city: 'Manchester', name: 'Manchester Airport', country: 'GB', lat: 53.3537, lon: -2.2750 },
    { code: 'CDG', city: 'Paris', name: 'Charles de Gaulle Airport', country: 'FR', lat: 49.0097, lon: 2.5479 },
    { code: 'AMS', city: 'Amsterdam', name: 'Amsterdam Airport Schiphol', country: 'NL', lat: 52.3105, lon: 4.7683 },
    { code: 'FRA', city: 'Frankfurt', name: 'Frankfurt Airport', country: 'DE', lat: 50.0379, lon: 8.5622 },
    { code: 'JFK', city: 'New York', name: 'John F. Kennedy International Airport', country: 'US', lat: 40.6413, lon: -73.7781 },
    { code: 'IAD', city: 'Washington', name: 'Washington Dulles International Airport', country: 'US', lat: 38.9531, lon: -77.4565 },
    { code: 'IAH', city: 'Houston', name: 'George Bush Intercontinental Airport', country: 'US', lat: 29.9902, lon: -95.3368 },
    { code: 'ATL', city: 'Atlanta', name: 'Hartsfield-Jackson Atlanta International Airport', country: 'US', lat: 33.6407, lon: -84.4277 },
    { code: 'YYZ', city: 'Toronto', name: 'Toronto Pearson International Airport', country: 'CA', lat: 43.6777, lon: -79.6248 },
    { code: 'GRU', city: 'São Paulo', name: 'São Paulo/Guarulhos International Airport', country: 'BR', lat: -23.4356, lon: -46.4731 },
    { code: 'BOM', city: 'Mumbai', name: 'Chhatrapati Shivaji Maharaj International Airport', country: 'IN', lat: 19.0896, lon: 72.8656 },
    { code: 'PEK', city: 'Beijing', name: 'Beijing Capital International Airport', country: 'CN', lat: 40.0799, lon: 116.6031 }
];

const COUNTRY_NAMES = {
    NG: 'Nigeria', GH: 'Ghana', SN: 'Senegal', CI: "Côte d'Ivoire", KE: 'Kenya', ET: 'Ethiopia', ZA: 'South Africa',
    EG: 'Egypt', MA: 'Morocco', RW: 'Rwanda', CM: 'Cameroon', AE: 'United Arab Emirates', QA: 'Qatar', SA: 'Saudi Arabia',
    TR: 'Türkiye', GB: 'United Kingdom', FR: 'France', NL: 'Netherlands', DE: 'Germany', US: 'United States', CA: 'Canada',
    BR: 'Brazil', IN: 'India', CN: 'China'
};

// Airlines the test supplier sells. `domestic`: flies inside Nigeria; `hubs`: where its international
// connections go through (empty = direct from Nigeria); `long`: flies long-haul.
const AIRLINES = [
    { code: 'P4', name: 'Air Peace', color: '#020181', domestic: true, regional: true, intl: ['LGW', 'DXB', 'JNB', 'ACC', 'DKR', 'ABJ', 'BOM'], aircraft: ['Boeing 737-500', 'Embraer 195-E2', 'Boeing 777-200'] },
    { code: 'QI', name: 'Ibom Air', color: '#138A5B', domestic: true, regional: true, intl: ['ACC'], aircraft: ['CRJ900', 'Airbus A220-300'] },
    { code: 'VK', name: 'ValueJet', color: '#7A5203', domestic: true, aircraft: ['CRJ900'] },
    { code: 'UN', name: 'United Nigeria Airlines', color: '#3D3DAB', domestic: true, aircraft: ['Embraer 145', 'Airbus A320'] },
    { code: 'OF', name: 'Overland Airways', color: '#1A1A18', domestic: true, aircraft: ['ATR 72', 'Embraer 175'] },
    { code: 'NCA', name: 'Arik Air', iata: 'W3', color: '#0F0F94', domestic: true, aircraft: ['Boeing 737-700', 'CRJ900'] },
    { code: 'BA', name: 'British Airways', color: '#01015A', intl: ['LHR'], aircraft: ['Boeing 787-9'] },
    { code: 'VS', name: 'Virgin Atlantic', color: '#BA1A1A', intl: ['LHR'], aircraft: ['Airbus A330-900'] },
    { code: 'EK', name: 'Emirates', color: '#7A5203', hub: 'DXB', aircraft: ['Boeing 777-300ER'] },
    { code: 'QR', name: 'Qatar Airways', color: '#5C0632', hub: 'DOH', aircraft: ['Boeing 787-8'] },
    { code: 'ET', name: 'Ethiopian Airlines', color: '#138A5B', hub: 'ADD', aircraft: ['Boeing 787-8', 'Airbus A350-900'] },
    { code: 'KQ', name: 'Kenya Airways', color: '#BA1A1A', hub: 'NBO', aircraft: ['Boeing 787-8'] },
    { code: 'AT', name: 'Royal Air Maroc', color: '#BA1A1A', hub: 'CMN', aircraft: ['Boeing 737-800', 'Boeing 787-9'] },
    { code: 'TK', name: 'Turkish Airlines', color: '#BA1A1A', hub: 'IST', aircraft: ['Airbus A330-300'] },
    { code: 'KL', name: 'KLM', color: '#0F0F94', hub: 'AMS', aircraft: ['Boeing 787-10'] },
    { code: 'AF', name: 'Air France', color: '#01015A', hub: 'CDG', aircraft: ['Airbus A350-900'] },
    { code: 'LH', name: 'Lufthansa', color: '#01015A', hub: 'FRA', aircraft: ['Airbus A330-300'] },
    { code: 'DL', name: 'Delta Air Lines', color: '#BA1A1A', intl: ['ATL', 'JFK'], aircraft: ['Airbus A330-900'] },
    { code: 'UA', name: 'United Airlines', color: '#01015A', intl: ['IAD', 'IAH'], aircraft: ['Boeing 787-8'] },
    { code: 'KP', name: 'ASKY Airlines', color: '#138A5B', regional: true, aircraft: ['Boeing 737-800'] }
];

const byCode = new Map(AIRPORTS.map(airport => [airport.code, airport]));
const airlineByCode = new Map(AIRLINES.map(airline => [airline.code, airline]));

function airport(code) { return byCode.get(String(code || '').toUpperCase()) || null; }
function airline(code) { return airlineByCode.get(String(code || '').toUpperCase()) || null; }
function countryName(code) { return COUNTRY_NAMES[code] || code; }

/** A city or airport search: exact code first, then cities/names that start with the words, then contain them. */
function searchAirports(query, limit = 8) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return AIRPORTS.filter(item => item.hub || ['ACC', 'LHR', 'DXB', 'JNB'].includes(item.code)).slice(0, limit);
    const scored = [];
    for (const item of AIRPORTS) {
        const code = item.code.toLowerCase();
        const city = item.city.toLowerCase();
        const name = item.name.toLowerCase();
        const country = countryName(item.country).toLowerCase();
        let score = 0;
        if (code === q) score = 100;
        else if (city === q) score = 90;
        else if (city.startsWith(q)) score = 80;
        else if (code.startsWith(q)) score = 70;
        else if (name.split(/\s+/).some(word => word.startsWith(q))) score = 60;
        else if (country.startsWith(q)) score = 50;
        else if (city.includes(q) || name.includes(q)) score = 40;
        if (score) scored.push({ item, score: score + (item.country === 'NG' ? 5 : 0) + (item.hub ? 2 : 0) });
    }
    return scored.sort((a, b) => b.score - a.score || a.item.city.localeCompare(b.item.city)).slice(0, limit).map(entry => entry.item);
}

/** Straight-line distance in km. */
function distanceKm(from, to) {
    const a = airport(from); const b = airport(to);
    if (!a || !b) return 0;
    const rad = Math.PI / 180;
    const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
        Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function isDomesticTrip(codes) {
    return codes.every(code => airport(code)?.country === 'NG');
}

/** Other airports in the same city or within ~150 km (e.g. Asaba for Onitsha). */
function nearbyAirports(code, maxKm = 160) {
    const origin = airport(code);
    if (!origin) return [];
    return AIRPORTS.filter(item => item.code !== origin.code && distanceKm(origin.code, item.code) <= maxKm);
}

function airportJson(item) {
    if (!item) return null;
    return { code: item.code, city: item.city, name: item.name, country: item.country, countryName: countryName(item.country) };
}

module.exports = { AIRPORTS, AIRLINES, airport, airline, airportJson, countryName, searchAirports, distanceKm, isDomesticTrip, nearbyAirports };
