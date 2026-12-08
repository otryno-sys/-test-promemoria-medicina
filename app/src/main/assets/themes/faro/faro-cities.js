/**
 * Un Passo Alla Volta — Tema Faro (Fase 1)
 * Catalogo offline di città verificate con coordinate geografiche, fusi orari IANA,
 * ricerca accent-insensitive (IT/EN) e disambiguazione delle omonimie.
 *
 * Nessuna dipendenza esterna o richiesta di rete.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.FaroCities = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const COUNTRIES = {
    IT: { it: 'Italia', en: 'Italy' },
    CH: { it: 'Svizzera', en: 'Switzerland' },
    FR: { it: 'Francia', en: 'France' },
    ES: { it: 'Spagna', en: 'Spain' },
    PT: { it: 'Portogallo', en: 'Portugal' },
    DE: { it: 'Germania', en: 'Germany' },
    AT: { it: 'Austria', en: 'Austria' },
    GB: { it: 'Regno Unito', en: 'United Kingdom' },
    IE: { it: 'Irlanda', en: 'Ireland' },
    NL: { it: 'Paesi Bassi', en: 'Netherlands' },
    BE: { it: 'Belgio', en: 'Belgium' },
    LU: { it: 'Lussemburgo', en: 'Luxembourg' },
    MC: { it: 'Principato di Monaco', en: 'Monaco' },
    SM: { it: 'San Marino', en: 'San Marino' },
    MT: { it: 'Malta', en: 'Malta' },
    GR: { it: 'Grecia', en: 'Greece' },
    CY: { it: 'Cipro', en: 'Cyprus' },
    HR: { it: 'Croazia', en: 'Croatia' },
    SI: { it: 'Slovenia', en: 'Slovenia' },
    CZ: { it: 'Repubblica Ceca', en: 'Czech Republic' },
    SK: { it: 'Slovacchia', en: 'Slovakia' },
    PL: { it: 'Polonia', en: 'Poland' },
    HU: { it: 'Ungheria', en: 'Hungary' },
    RO: { it: 'Romania', en: 'Romania' },
    BG: { it: 'Bulgaria', en: 'Bulgaria' },
    RS: { it: 'Serbia', en: 'Serbia' },
    AL: { it: 'Albania', en: 'Albania' },
    DK: { it: 'Danimarca', en: 'Denmark' },
    SE: { it: 'Svezia', en: 'Sweden' },
    NO: { it: 'Norvegia', en: 'Norway' },
    FI: { it: 'Finlandia', en: 'Finland' },
    IS: { it: 'Islanda', en: 'Iceland' },
    EE: { it: 'Estonia', en: 'Estonia' },
    LV: { it: 'Lettonia', en: 'Latvia' },
    LT: { it: 'Lituania', en: 'Lithuania' },
    UA: { it: 'Ucraina', en: 'Ukraine' },
    TR: { it: 'Turchia', en: 'Turkey' },
    US: { it: 'Stati Uniti', en: 'United States' },
    CA: { it: 'Canada', en: 'Canada' },
    MX: { it: 'Messico', en: 'Mexico' },
    CR: { it: 'Costa Rica', en: 'Costa Rica' },
    PA: { it: 'Panama', en: 'Panama' },
    CU: { it: 'Cuba', en: 'Cuba' },
    BR: { it: 'Brasile', en: 'Brazil' },
    AR: { it: 'Argentina', en: 'Argentina' },
    CL: { it: 'Cile', en: 'Chile' },
    CO: { it: 'Colombia', en: 'Colombia' },
    PE: { it: 'Perù', en: 'Peru' },
    UY: { it: 'Uruguay', en: 'Uruguay' },
    EC: { it: 'Ecuador', en: 'Ecuador' },
    VE: { it: 'Venezuela', en: 'Venezuela' },
    JP: { it: 'Giappone', en: 'Japan' },
    KR: { it: 'Corea del Sud', en: 'South Korea' },
    CN: { it: 'Cina', en: 'China' },
    HK: { it: 'Hong Kong', en: 'Hong Kong' },
    TW: { it: 'Taiwan', en: 'Taiwan' },
    SG: { it: 'Singapore', en: 'Singapore' },
    TH: { it: 'Thailandia', en: 'Thailand' },
    VN: { it: 'Vietnam', en: 'Vietnam' },
    ID: { it: 'Indonesia', en: 'Indonesia' },
    MY: { it: 'Malesia', en: 'Malaysia' },
    PH: { it: 'Filippine', en: 'Philippines' },
    IN: { it: 'India', en: 'India' },
    AE: { it: 'Emirati Arabi Uniti', en: 'United Arab Emirates' },
    QA: { it: 'Qatar', en: 'Qatar' },
    SA: { it: 'Arabia Saudita', en: 'Saudi Arabia' },
    IL: { it: 'Israele', en: 'Israel' },
    JO: { it: 'Giordania', en: 'Jordan' },
    LB: { it: 'Libano', en: 'Lebanon' },
    EG: { it: 'Egitto', en: 'Egypt' },
    MA: { it: 'Marocco', en: 'Morocco' },
    TN: { it: 'Tunisia', en: 'Tunisia' },
    DZ: { it: 'Algeria', en: 'Algeria' },
    LY: { it: 'Libia', en: 'Libya' },
    ZA: { it: 'Sudafrica', en: 'South Africa' },
    KE: { it: 'Kenya', en: 'Kenya' },
    NG: { it: 'Nigeria', en: 'Nigeria' },
    ET: { it: 'Etiopia', en: 'Ethiopia' },
    SN: { it: 'Senegal', en: 'Senegal' },
    SC: { it: 'Seychelles', en: 'Seychelles' },
    AU: { it: 'Australia', en: 'Australia' },
    NZ: { it: 'Nuova Zelanda', en: 'New Zealand' },
    SJ: { it: 'Svalbard (Norvegia)', en: 'Svalbard (Norway)' }
  };

  // Formato tupla: [id, name, region, countryCode, lat, lon, tz, aliases?]
  const RAW_CITIES = [
    // ================= ITALIA (capoluoghi di provincia + località principali) =================
    ['it-roma', 'Roma', 'Lazio', 'IT', 41.9028, 12.4964, 'Europe/Rome', ['Rome']],
    ['it-milano', 'Milano', 'Lombardia', 'IT', 45.4642, 9.1900, 'Europe/Rome', ['Milan']],
    ['it-napoli', 'Napoli', 'Campania', 'IT', 40.8518, 14.2681, 'Europe/Rome', ['Naples']],
    ['it-torino', 'Torino', 'Piemonte', 'IT', 45.0703, 7.6869, 'Europe/Rome', ['Turin']],
    ['it-palermo', 'Palermo', 'Sicilia', 'IT', 38.1157, 13.3615, 'Europe/Rome'],
    ['it-genova', 'Genova', 'Liguria', 'IT', 44.4056, 8.9463, 'Europe/Rome', ['Genoa']],
    ['it-bologna', 'Bologna', 'Emilia-Romagna', 'IT', 44.4949, 11.3426, 'Europe/Rome'],
    ['it-firenze', 'Firenze', 'Toscana', 'IT', 43.7696, 11.2558, 'Europe/Rome', ['Florence']],
    ['it-bari', 'Bari', 'Puglia', 'IT', 41.1171, 16.8719, 'Europe/Rome'],
    ['it-catania', 'Catania', 'Sicilia', 'IT', 37.5079, 15.0830, 'Europe/Rome'],
    ['it-venezia', 'Venezia', 'Veneto', 'IT', 45.4408, 12.3155, 'Europe/Rome', ['Venice']],
    ['it-verona', 'Verona', 'Veneto', 'IT', 45.4384, 10.9916, 'Europe/Rome'],
    ['it-messina', 'Messina', 'Sicilia', 'IT', 38.1938, 15.5540, 'Europe/Rome'],
    ['it-padova', 'Padova', 'Veneto', 'IT', 45.4064, 11.8768, 'Europe/Rome', ['Padua']],
    ['it-trieste', 'Trieste', 'Friuli-Venezia Giulia', 'IT', 45.6495, 13.7768, 'Europe/Rome'],
    ['it-brescia', 'Brescia', 'Lombardia', 'IT', 45.5416, 10.2118, 'Europe/Rome'],
    ['it-parma', 'Parma', 'Emilia-Romagna', 'IT', 44.8015, 10.3279, 'Europe/Rome'],
    ['it-taranto', 'Taranto', 'Puglia', 'IT', 40.4644, 17.2470, 'Europe/Rome'],
    ['it-prato', 'Prato', 'Toscana', 'IT', 43.8777, 11.1022, 'Europe/Rome'],
    ['it-modena', 'Modena', 'Emilia-Romagna', 'IT', 44.6471, 10.9252, 'Europe/Rome'],
    ['it-reggio-calabria', 'Reggio Calabria', 'Calabria', 'IT', 38.1113, 15.6476, 'Europe/Rome', ['Reggio di Calabria']],
    ['it-reggio-emilia', 'Reggio Emilia', 'Emilia-Romagna', 'IT', 44.6989, 10.6297, 'Europe/Rome', ["Reggio nell'Emilia"]],
    ['it-perugia', 'Perugia', 'Umbria', 'IT', 43.1107, 12.3908, 'Europe/Rome'],
    ['it-ravenna', 'Ravenna', 'Emilia-Romagna', 'IT', 44.4184, 12.2035, 'Europe/Rome'],
    ['it-livorno', 'Livorno', 'Toscana', 'IT', 43.5485, 10.3106, 'Europe/Rome', ['Leghorn']],
    ['it-cagliari', 'Cagliari', 'Sardegna', 'IT', 39.2238, 9.1217, 'Europe/Rome'],
    ['it-foggia', 'Foggia', 'Puglia', 'IT', 41.4622, 15.5446, 'Europe/Rome'],
    ['it-rimini', 'Rimini', 'Emilia-Romagna', 'IT', 44.0678, 12.5695, 'Europe/Rome'],
    ['it-salerno', 'Salerno', 'Campania', 'IT', 40.6824, 14.7681, 'Europe/Rome'],
    ['it-ferrara', 'Ferrara', 'Emilia-Romagna', 'IT', 44.8381, 11.6198, 'Europe/Rome'],
    ['it-sassari', 'Sassari', 'Sardegna', 'IT', 40.7259, 8.5557, 'Europe/Rome'],
    ['it-latina', 'Latina', 'Lazio', 'IT', 41.4676, 12.9036, 'Europe/Rome'],
    ['it-monza', 'Monza', 'Lombardia', 'IT', 45.5845, 9.2744, 'Europe/Rome'],
    ['it-siracusa', 'Siracusa', 'Sicilia', 'IT', 37.0755, 15.2866, 'Europe/Rome', ['Syracuse']],
    ['it-pescara', 'Pescara', 'Abruzzo', 'IT', 42.4618, 14.2161, 'Europe/Rome'],
    ['it-bergamo', 'Bergamo', 'Lombardia', 'IT', 45.6983, 9.6773, 'Europe/Rome'],
    ['it-forli', 'Forlì', 'Emilia-Romagna', 'IT', 44.2227, 12.0407, 'Europe/Rome'],
    ['it-trento', 'Trento', 'Trentino-Alto Adige', 'IT', 46.0748, 11.1217, 'Europe/Rome'],
    ['it-vicenza', 'Vicenza', 'Veneto', 'IT', 45.5455, 11.5354, 'Europe/Rome'],
    ['it-terni', 'Terni', 'Umbria', 'IT', 42.5636, 12.6427, 'Europe/Rome'],
    ['it-bolzano', 'Bolzano', 'Trentino-Alto Adige', 'IT', 46.4983, 11.3548, 'Europe/Rome', ['Bozen']],
    ['it-novara', 'Novara', 'Piemonte', 'IT', 45.4469, 8.6222, 'Europe/Rome'],
    ['it-piacenza', 'Piacenza', 'Emilia-Romagna', 'IT', 45.0526, 9.6930, 'Europe/Rome'],
    ['it-ancona', 'Ancona', 'Marche', 'IT', 43.6158, 13.5189, 'Europe/Rome'],
    ['it-andria', 'Andria', 'Puglia', 'IT', 41.2312, 16.2917, 'Europe/Rome'],
    ['it-arezzo', 'Arezzo', 'Toscana', 'IT', 43.4633, 11.8796, 'Europe/Rome'],
    ['it-udine', 'Udine', 'Friuli-Venezia Giulia', 'IT', 46.0711, 13.2346, 'Europe/Rome'],
    ['it-cesena', 'Cesena', 'Emilia-Romagna', 'IT', 44.1396, 12.2464, 'Europe/Rome'],
    ['it-lecce', 'Lecce', 'Puglia', 'IT', 40.3515, 18.1750, 'Europe/Rome'],
    ['it-pesaro', 'Pesaro', 'Marche', 'IT', 43.9102, 12.9133, 'Europe/Rome'],
    ['it-barletta', 'Barletta', 'Puglia', 'IT', 41.3143, 16.2817, 'Europe/Rome'],
    ['it-alessandria', 'Alessandria', 'Piemonte', 'IT', 44.9122, 8.6153, 'Europe/Rome'],
    ['it-la-spezia', 'La Spezia', 'Liguria', 'IT', 44.1025, 9.8241, 'Europe/Rome'],
    ['it-pisa', 'Pisa', 'Toscana', 'IT', 43.7228, 10.4017, 'Europe/Rome'],
    ['it-pistoia', 'Pistoia', 'Toscana', 'IT', 43.9303, 10.9079, 'Europe/Rome'],
    ['it-lucca', 'Lucca', 'Toscana', 'IT', 43.8429, 10.5027, 'Europe/Rome'],
    ['it-catanzaro', 'Catanzaro', 'Calabria', 'IT', 38.9098, 16.5877, 'Europe/Rome'],
    ['it-brindisi', 'Brindisi', 'Puglia', 'IT', 40.6327, 17.9418, 'Europe/Rome'],
    ['it-como', 'Como', 'Lombardia', 'IT', 45.8081, 9.0852, 'Europe/Rome'],
    ['it-treviso', 'Treviso', 'Veneto', 'IT', 45.6669, 12.2430, 'Europe/Rome'],
    ['it-varese', 'Varese', 'Lombardia', 'IT', 45.8206, 8.8251, 'Europe/Rome'],
    ['it-grosseto', 'Grosseto', 'Toscana', 'IT', 42.7635, 11.1124, 'Europe/Rome'],
    ['it-asti', 'Asti', 'Piemonte', 'IT', 44.9008, 8.2064, 'Europe/Rome'],
    ['it-ragusa', 'Ragusa', 'Sicilia', 'IT', 36.9269, 14.7255, 'Europe/Rome'],
    ['it-caserta', 'Caserta', 'Campania', 'IT', 41.0725, 14.3311, 'Europe/Rome'],
    ['it-cremona', 'Cremona', 'Lombardia', 'IT', 45.1332, 10.0227, 'Europe/Rome'],
    ['it-pavia', 'Pavia', 'Lombardia', 'IT', 45.1847, 9.1582, 'Europe/Rome'],
    ['it-massa', 'Massa', 'Toscana', 'IT', 44.0354, 10.1414, 'Europe/Rome'],
    ['it-trapani', 'Trapani', 'Sicilia', 'IT', 38.0176, 12.5365, 'Europe/Rome'],
    ['it-cosenza', 'Cosenza', 'Calabria', 'IT', 39.2983, 16.2537, 'Europe/Rome'],
    ['it-potenza', 'Potenza', 'Basilicata', 'IT', 40.6404, 15.8056, 'Europe/Rome'],
    ['it-laquila', "L'Aquila", 'Abruzzo', 'IT', 42.3498, 13.3995, 'Europe/Rome', ['Aquila']],
    ['it-viterbo', 'Viterbo', 'Lazio', 'IT', 42.4207, 12.1077, 'Europe/Rome'],
    ['it-benevento', 'Benevento', 'Campania', 'IT', 41.1298, 14.7826, 'Europe/Rome'],
    ['it-savona', 'Savona', 'Liguria', 'IT', 44.3091, 8.4772, 'Europe/Rome'],
    ['it-matera', 'Matera', 'Basilicata', 'IT', 40.6664, 16.6043, 'Europe/Rome'],
    ['it-crotone', 'Crotone', 'Calabria', 'IT', 39.0808, 17.1271, 'Europe/Rome'],
    ['it-caltanissetta', 'Caltanissetta', 'Sicilia', 'IT', 37.4901, 14.0629, 'Europe/Rome'],
    ['it-agrigento', 'Agrigento', 'Sicilia', 'IT', 37.3111, 13.5765, 'Europe/Rome'],
    ['it-enna', 'Enna', 'Sicilia', 'IT', 37.5676, 14.2795, 'Europe/Rome'],
    ['it-avellino', 'Avellino', 'Campania', 'IT', 40.9144, 14.7906, 'Europe/Rome'],
    ['it-campobasso', 'Campobasso', 'Molise', 'IT', 41.5603, 14.6627, 'Europe/Rome'],
    ['it-isernia', 'Isernia', 'Molise', 'IT', 41.5960, 14.2332, 'Europe/Rome'],
    ['it-chieti', 'Chieti', 'Abruzzo', 'IT', 42.3512, 14.1676, 'Europe/Rome'],
    ['it-teramo', 'Teramo', 'Abruzzo', 'IT', 42.6589, 13.7044, 'Europe/Rome'],
    ['it-ascoli-piceno', 'Ascoli Piceno', 'Marche', 'IT', 42.8544, 13.5749, 'Europe/Rome'],
    ['it-macerata', 'Macerata', 'Marche', 'IT', 43.2989, 13.4533, 'Europe/Rome'],
    ['it-fermo', 'Fermo', 'Marche', 'IT', 43.1606, 13.7184, 'Europe/Rome'],
    ['it-frosinone', 'Frosinone', 'Lazio', 'IT', 41.6401, 13.3509, 'Europe/Rome'],
    ['it-rieti', 'Rieti', 'Lazio', 'IT', 42.4044, 12.8567, 'Europe/Rome'],
    ['it-siena', 'Siena', 'Toscana', 'IT', 43.3188, 11.3308, 'Europe/Rome'],
    ['it-imperia', 'Imperia', 'Liguria', 'IT', 43.8897, 8.0395, 'Europe/Rome'],
    ['it-mantova', 'Mantova', 'Lombardia', 'IT', 45.1564, 10.7914, 'Europe/Rome', ['Mantua']],
    ['it-lecco', 'Lecco', 'Lombardia', 'IT', 45.8566, 9.3977, 'Europe/Rome'],
    ['it-lodi', 'Lodi', 'Lombardia', 'IT', 45.3097, 9.5037, 'Europe/Rome'],
    ['it-sondrio', 'Sondrio', 'Lombardia', 'IT', 46.1699, 9.8788, 'Europe/Rome'],
    ['it-biella', 'Biella', 'Piemonte', 'IT', 45.5629, 8.0583, 'Europe/Rome'],
    ['it-cuneo', 'Cuneo', 'Piemonte', 'IT', 44.3845, 7.5427, 'Europe/Rome'],
    ['it-vercelli', 'Vercelli', 'Piemonte', 'IT', 45.3202, 8.4186, 'Europe/Rome'],
    ['it-verbania', 'Verbania', 'Piemonte', 'IT', 45.9215, 8.5516, 'Europe/Rome'],
    ['it-aosta', 'Aosta', "Valle d'Aosta", 'IT', 45.7349, 7.3131, 'Europe/Rome'],
    ['it-gorizia', 'Gorizia', 'Friuli-Venezia Giulia', 'IT', 45.9409, 13.6217, 'Europe/Rome'],
    ['it-pordenone', 'Pordenone', 'Friuli-Venezia Giulia', 'IT', 45.9636, 12.6606, 'Europe/Rome'],
    ['it-belluno', 'Belluno', 'Veneto', 'IT', 46.1425, 12.2167, 'Europe/Rome'],
    ['it-rovigo', 'Rovigo', 'Veneto', 'IT', 45.0703, 11.7902, 'Europe/Rome'],
    ['it-nuoro', 'Nuoro', 'Sardegna', 'IT', 40.3210, 9.3311, 'Europe/Rome'],
    ['it-oristano', 'Oristano', 'Sardegna', 'IT', 39.9062, 8.5884, 'Europe/Rome'],
    ['it-olbia', 'Olbia', 'Sardegna', 'IT', 40.9236, 9.4964, 'Europe/Rome'],
    ['it-vibo-valentia', 'Vibo Valentia', 'Calabria', 'IT', 38.6754, 16.1011, 'Europe/Rome'],
    ['it-trani', 'Trani', 'Puglia', 'IT', 41.2775, 16.4181, 'Europe/Rome'],
    ['it-sanremo', 'Sanremo', 'Liguria', 'IT', 43.8160, 7.7760, 'Europe/Rome', ['San Remo']],
    ['it-alghero', 'Alghero', 'Sardegna', 'IT', 40.5580, 8.3193, 'Europe/Rome'],
    ['it-taormina', 'Taormina', 'Sicilia', 'IT', 37.8516, 15.2853, 'Europe/Rome'],
    ['it-amalfi', 'Amalfi', 'Campania', 'IT', 40.6340, 14.6027, 'Europe/Rome'],

    // ================= EUROPA (incluse omonimie & latitudini nordiche/polari) =================
    ['gb-london', 'London', 'England', 'GB', 51.5074, -0.1278, 'Europe/London', ['Londra']],
    ['gb-edinburgh', 'Edinburgh', 'Scotland', 'GB', 55.9533, -3.1883, 'Europe/London', ['Edimburgo']],
    ['gb-manchester', 'Manchester', 'England', 'GB', 53.4808, -2.2426, 'Europe/London'],
    ['gb-birmingham', 'Birmingham', 'England', 'GB', 52.4862, -1.8904, 'Europe/London'],
    ['gb-cambridge', 'Cambridge', 'England', 'GB', 52.2053, 0.1218, 'Europe/London'],
    ['gb-perth', 'Perth', 'Scotland', 'GB', 56.3950, -3.4308, 'Europe/London'],
    ['gb-belfast', 'Belfast', 'Northern Ireland', 'GB', 54.5973, -5.9301, 'Europe/London'],
    ['ie-dublin', 'Dublin', 'Leinster', 'IE', 53.3498, -6.2603, 'Europe/Dublin', ['Dublino']],
    ['ie-cork', 'Cork', 'Munster', 'IE', 51.8985, -8.4756, 'Europe/Dublin'],
    ['fr-paris', 'Paris', 'Île-de-France', 'FR', 48.8566, 2.3522, 'Europe/Paris', ['Parigi']],
    ['fr-marseille', 'Marseille', 'Provence-Alpes-Côte d\'Azur', 'FR', 43.2965, 5.3698, 'Europe/Paris', ['Marsiglia']],
    ['fr-lyon', 'Lyon', 'Auvergne-Rhône-Alpes', 'FR', 45.7640, 4.8357, 'Europe/Paris', ['Lione']],
    ['fr-nice', 'Nice', 'Provence-Alpes-Côte d\'Azur', 'FR', 43.7102, 7.2620, 'Europe/Paris', ['Nizza']],
    ['fr-toulouse', 'Toulouse', 'Occitanie', 'FR', 43.6047, 1.4442, 'Europe/Paris', ['Tolosa']],
    ['fr-bordeaux', 'Bordeaux', 'Nouvelle-Aquitaine', 'FR', 44.8378, -0.5792, 'Europe/Paris'],
    ['fr-strasbourg', 'Strasbourg', 'Grand Est', 'FR', 48.5734, 7.7521, 'Europe/Paris', ['Strasburgo']],
    ['fr-nantes', 'Nantes', 'Pays de la Loire', 'FR', 47.2184, -1.5536, 'Europe/Paris'],
    ['es-madrid', 'Madrid', 'Comunidad de Madrid', 'ES', 40.4168, -3.7038, 'Europe/Madrid'],
    ['es-barcelona', 'Barcelona', 'Cataluña', 'ES', 41.3874, 2.1686, 'Europe/Madrid', ['Barcellona']],
    ['es-valencia', 'Valencia', 'Comunidad Valenciana', 'ES', 39.4699, -0.3763, 'Europe/Madrid'],
    ['es-sevilla', 'Sevilla', 'Andalucía', 'ES', 37.3891, -5.9845, 'Europe/Madrid', ['Siviglia', 'Seville']],
    ['es-cordoba', 'Córdoba', 'Andalucía', 'ES', 37.8882, -4.7794, 'Europe/Madrid', ['Cordova']],
    ['es-malaga', 'Málaga', 'Andalucía', 'ES', 36.7213, -4.4214, 'Europe/Madrid'],
    ['es-bilbao', 'Bilbao', 'País Vasco', 'ES', 43.2630, -2.9350, 'Europe/Madrid'],
    ['es-santiago', 'Santiago de Compostela', 'Galicia', 'ES', 42.8782, -8.5448, 'Europe/Madrid', ['Santiago']],
    ['es-palma', 'Palma de Mallorca', 'Islas Baleares', 'ES', 39.5696, 2.6502, 'Europe/Madrid', ['Palma']],
    ['es-las-palmas', 'Las Palmas de Gran Canaria', 'Islas Canarias', 'ES', 28.1235, -15.4363, 'Atlantic/Canary', ['Las Palmas']],
    ['es-tenerife', 'Santa Cruz de Tenerife', 'Islas Canarias', 'ES', 28.4636, -16.2518, 'Atlantic/Canary', ['Tenerife']],
    ['pt-lisbon', 'Lisboa', 'Lisboa', 'PT', 38.7223, -9.1393, 'Europe/Lisbon', ['Lisbona', 'Lisbon']],
    ['pt-porto', 'Porto', 'Norte', 'PT', 41.1579, -8.6291, 'Europe/Lisbon', ['Oporto']],
    ['pt-funchal', 'Funchal', 'Madeira', 'PT', 32.6669, -16.9241, 'Atlantic/Madeira'],
    ['pt-ponta-delgada', 'Ponta Delgada', 'Açores', 'PT', 37.7412, -25.6756, 'Atlantic/Azores'],
    ['de-berlin', 'Berlin', 'Berlin', 'DE', 52.5200, 13.4050, 'Europe/Berlin', ['Berlino']],
    ['de-munich', 'München', 'Bayern', 'DE', 48.1351, 11.5820, 'Europe/Berlin', ['Monaco di Baviera', 'Munich']],
    ['de-hamburg', 'Hamburg', 'Hamburg', 'DE', 53.5511, 9.9937, 'Europe/Berlin', ['Amburgo']],
    ['de-frankfurt', 'Frankfurt am Main', 'Hessen', 'DE', 50.1109, 8.6821, 'Europe/Berlin', ['Francoforte', 'Frankfurt']],
    ['de-cologne', 'Köln', 'Nordrhein-Westfalen', 'DE', 50.9375, 6.9603, 'Europe/Berlin', ['Colonia', 'Cologne']],
    ['de-stuttgart', 'Stuttgart', 'Baden-Württemberg', 'DE', 48.7758, 9.1829, 'Europe/Berlin', ['Stoccarda']],
    ['de-dusseldorf', 'Düsseldorf', 'Nordrhein-Westfalen', 'DE', 51.2277, 6.7735, 'Europe/Berlin'],
    ['de-leipzig', 'Leipzig', 'Sachsen', 'DE', 51.3397, 12.3731, 'Europe/Berlin', ['Lipsia']],
    ['at-vienna', 'Wien', 'Wien', 'AT', 48.2082, 16.3738, 'Europe/Vienna', ['Vienna']],
    ['at-salzburg', 'Salzburg', 'Salzburg', 'AT', 47.8095, 13.0550, 'Europe/Vienna', ['Salisburgo']],
    ['at-innsbruck', 'Innsbruck', 'Tirol', 'AT', 47.2692, 11.4041, 'Europe/Vienna'],
    ['at-graz', 'Graz', 'Steiermark', 'AT', 47.0707, 15.4395, 'Europe/Vienna'],
    ['ch-zurich', 'Zürich', 'Zürich', 'CH', 47.3769, 8.5417, 'Europe/Zurich', ['Zurigo', 'Zurich']],
    ['ch-geneva', 'Genève', 'Genève', 'CH', 46.2044, 6.1432, 'Europe/Zurich', ['Ginevra', 'Geneva']],
    ['ch-bern', 'Bern', 'Bern', 'CH', 46.9480, 7.4474, 'Europe/Zurich', ['Berna']],
    ['ch-basel', 'Basel', 'Basel-Stadt', 'CH', 47.5596, 7.5886, 'Europe/Zurich', ['Basilea']],
    ['ch-lugano', 'Lugano', 'Ticino', 'CH', 46.0037, 8.9511, 'Europe/Zurich'],
    ['nl-amsterdam', 'Amsterdam', 'Noord-Holland', 'NL', 52.3676, 4.9041, 'Europe/Amsterdam'],
    ['nl-rotterdam', 'Rotterdam', 'Zuid-Holland', 'NL', 51.9244, 4.4777, 'Europe/Amsterdam'],
    ['nl-utrecht', 'Utrecht', 'Utrecht', 'NL', 52.0907, 5.1214, 'Europe/Amsterdam'],
    ['be-brussels', 'Bruxelles', 'Bruxelles-Capitale', 'BE', 50.8503, 4.3517, 'Europe/Brussels', ['Bruxelles', 'Brussels', 'Brussel']],
    ['be-antwerp', 'Antwerpen', 'Vlaanderen', 'BE', 51.2194, 4.4025, 'Europe/Brussels', ['Anversa', 'Antwerp']],
    ['lu-luxembourg', 'Luxembourg', 'Luxembourg', 'LU', 49.6116, 6.1319, 'Europe/Luxembourg', ['Lussemburgo']],
    ['mc-monaco', 'Monaco', 'Monaco', 'MC', 43.7384, 7.4246, 'Europe/Monaco', ['Montecarlo']],
    ['sm-san-marino', 'San Marino', 'San Marino', 'SM', 43.9356, 12.4473, 'Europe/San_Marino'],
    ['mt-valletta', 'Valletta', 'Malta', 'MT', 35.8989, 14.5146, 'Europe/Malta', ['La Valletta']],
    ['gr-athens', 'Athina', 'Attica', 'GR', 37.9838, 23.7275, 'Europe/Athens', ['Atene', 'Athens']],
    ['gr-thessaloniki', 'Thessaloniki', 'Central Macedonia', 'GR', 40.6401, 22.9444, 'Europe/Athens', ['Salonicco']],
    ['cy-nicosia', 'Nicosia', 'Nicosia', 'CY', 35.1856, 33.3823, 'Asia/Nicosia', ['Lefkosia']],
    ['hr-zagreb', 'Zagreb', 'Zagreb', 'HR', 45.8150, 15.9819, 'Europe/Zagreb', ['Zagabria']],
    ['hr-split', 'Split', 'Dalmacija', 'HR', 43.5081, 16.4402, 'Europe/Zagreb', ['Spalato']],
    ['hr-dubrovnik', 'Dubrovnik', 'Dalmacija', 'HR', 42.6507, 18.0944, 'Europe/Zagreb', ['Ragusa di Dalmazia']],
    ['si-ljubljana', 'Ljubljana', 'Osrednjeslovenska', 'SI', 46.0569, 14.5058, 'Europe/Ljubljana', ['Lubiana']],
    ['cz-prague', 'Praha', 'Praha', 'CZ', 50.0755, 14.4378, 'Europe/Prague', ['Praga', 'Prague']],
    ['sk-bratislava', 'Bratislava', 'Bratislava', 'SK', 48.1486, 17.1077, 'Europe/Bratislava'],
    ['pl-warsaw', 'Warszawa', 'Mazowieckie', 'PL', 52.2297, 21.0122, 'Europe/Warsaw', ['Varsavia', 'Warsaw']],
    ['pl-krakow', 'Kraków', 'Małopolskie', 'PL', 50.0647, 19.9450, 'Europe/Warsaw', ['Cracovia', 'Krakow']],
    ['pl-gdansk', 'Gdańsk', 'Pomorskie', 'PL', 54.3520, 18.6466, 'Europe/Warsaw', ['Danzica', 'Gdansk']],
    ['hu-budapest', 'Budapest', 'Budapest', 'HU', 47.4979, 19.0402, 'Europe/Budapest'],
    ['ro-bucharest', 'București', 'București', 'RO', 44.4268, 26.1025, 'Europe/Bucharest', ['Bucarest', 'Bucharest']],
    ['bg-sofia', 'Sofia', 'Sofia', 'BG', 42.6977, 23.3219, 'Europe/Sofia'],
    ['rs-belgrade', 'Beograd', 'Central Serbia', 'RS', 44.7866, 20.4489, 'Europe/Belgrade', ['Belgrado', 'Belgrade']],
    ['al-tirana', 'Tirana', 'Tirana', 'AL', 41.3275, 19.8187, 'Europe/Tirane'],
    ['dk-copenhagen', 'København', 'Hovedstaden', 'DK', 55.6761, 12.5683, 'Europe/Copenhagen', ['Copenaghen', 'Copenhagen']],
    ['se-stockholm', 'Stockholm', 'Stockholm', 'SE', 59.3293, 18.0686, 'Europe/Stockholm', ['Stoccolma']],
    ['se-gothenburg', 'Göteborg', 'Västra Götaland', 'SE', 57.7089, 11.9746, 'Europe/Stockholm', ['Gothenburg']],
    ['se-kiruna', 'Kiruna', 'Norrbotten', 'SE', 67.8558, 20.2253, 'Europe/Stockholm'],
    ['no-oslo', 'Oslo', 'Oslo', 'NO', 59.9139, 10.7522, 'Europe/Oslo'],
    ['no-bergen', 'Bergen', 'Vestland', 'NO', 60.3913, 5.3221, 'Europe/Oslo'],
    ['no-tromso', 'Tromsø', 'Troms', 'NO', 69.6492, 18.9553, 'Europe/Oslo', ['Tromso']],
    ['sj-longyearbyen', 'Longyearbyen', 'Svalbard', 'SJ', 78.2232, 15.6267, 'Arctic/Longyearbyen'],
    ['fi-helsinki', 'Helsinki', 'Uusimaa', 'FI', 60.1699, 24.9384, 'Europe/Helsinki'],
    ['fi-rovaniemi', 'Rovaniemi', 'Lapland', 'FI', 66.5039, 25.7294, 'Europe/Helsinki'],
    ['is-reykjavik', 'Reykjavík', 'Capital Region', 'IS', 64.1466, -21.9426, 'Atlantic/Reykjavik', ['Reykjavik']],
    ['ee-tallinn', 'Tallinn', 'Harju', 'EE', 59.4370, 24.7536, 'Europe/Tallinn'],
    ['lv-riga', 'Rīga', 'Rīga', 'LV', 56.9496, 24.1052, 'Europe/Riga', ['Riga']],
    ['lt-vilnius', 'Vilnius', 'Vilnius', 'LT', 54.6872, 25.2797, 'Europe/Vilnius'],
    ['ua-kyiv', 'Kyiv', 'Kyiv', 'UA', 50.4501, 30.5234, 'Europe/Kyiv', ['Kiev']],
    ['tr-istanbul', 'İstanbul', 'Marmara', 'TR', 41.0082, 28.9784, 'Europe/Istanbul', ['Istanbul']],
    ['tr-ankara', 'Ankara', 'Central Anatolia', 'TR', 39.9334, 32.8597, 'Europe/Istanbul'],
    ['tr-izmir', 'İzmir', 'Aegean', 'TR', 38.4237, 27.1428, 'Europe/Istanbul', ['Smirne', 'Izmir']],

    // ================= NORD E CENTRO AMERICA (incluse omonimie) =================
    ['us-new-york', 'New York', 'New York', 'US', 40.7128, -74.0060, 'America/New_York', ['New York City', 'NYC']],
    ['us-los-angeles', 'Los Angeles', 'California', 'US', 34.0522, -118.2437, 'America/Los_Angeles', ['LA']],
    ['us-chicago', 'Chicago', 'Illinois', 'US', 41.8781, -87.6298, 'America/Chicago'],
    ['us-san-francisco', 'San Francisco', 'California', 'US', 37.7749, -122.4194, 'America/Los_Angeles'],
    ['us-san-jose', 'San Jose', 'California', 'US', 37.3382, -121.8863, 'America/Los_Angeles'],
    ['us-miami', 'Miami', 'Florida', 'US', 25.7617, -80.1918, 'America/New_York'],
    ['us-boston', 'Boston', 'Massachusetts', 'US', 42.3601, -71.0589, 'America/New_York'],
    ['us-cambridge', 'Cambridge', 'Massachusetts', 'US', 42.3736, -71.1097, 'America/New_York'],
    ['us-washington', 'Washington', 'District of Columbia', 'US', 38.9072, -77.0369, 'America/New_York', ['Washington DC']],
    ['us-alexandria', 'Alexandria', 'Virginia', 'US', 38.8048, -77.0469, 'America/New_York'],
    ['us-seattle', 'Seattle', 'Washington', 'US', 47.6062, -122.3321, 'America/Los_Angeles'],
    ['us-denver', 'Denver', 'Colorado', 'US', 39.7392, -104.9903, 'America/Denver'],
    ['us-austin', 'Austin', 'Texas', 'US', 30.2672, -97.7431, 'America/Chicago'],
    ['us-houston', 'Houston', 'Texas', 'US', 29.7604, -95.3698, 'America/Chicago'],
    ['us-phoenix', 'Phoenix', 'Arizona', 'US', 33.4484, -112.0740, 'America/Phoenix'],
    ['us-atlanta', 'Atlanta', 'Georgia', 'US', 33.7490, -84.3880, 'America/New_York'],
    ['us-philadelphia', 'Philadelphia', 'Pennsylvania', 'US', 39.9526, -75.1652, 'America/New_York', ['Filadelfia']],
    ['us-san-diego', 'San Diego', 'California', 'US', 32.7157, -117.1611, 'America/Los_Angeles'],
    ['us-las-vegas', 'Las Vegas', 'Nevada', 'US', 36.1699, -115.1398, 'America/Los_Angeles'],
    ['us-new-orleans', 'New Orleans', 'Louisiana', 'US', 29.9511, -90.0715, 'America/Chicago'],
    ['us-melbourne-fl', 'Melbourne', 'Florida', 'US', 28.0836, -80.6081, 'America/New_York'],
    ['us-naples-fl', 'Naples', 'Florida', 'US', 26.1420, -81.7948, 'America/New_York'],
    ['us-anchorage', 'Anchorage', 'Alaska', 'US', 61.2181, -149.9003, 'America/Anchorage'],
    ['us-honolulu', 'Honolulu', 'Hawaii', 'US', 21.3069, -157.8583, 'Pacific/Honolulu'],
    ['ca-toronto', 'Toronto', 'Ontario', 'CA', 43.6532, -79.3832, 'America/Toronto'],
    ['ca-london-on', 'London', 'Ontario', 'CA', 42.9849, -81.2453, 'America/Toronto'],
    ['ca-montreal', 'Montréal', 'Québec', 'CA', 45.5017, -73.5673, 'America/Toronto', ['Montreal']],
    ['ca-vancouver', 'Vancouver', 'British Columbia', 'CA', 49.2827, -123.1207, 'America/Vancouver'],
    ['ca-victoria-bc', 'Victoria', 'British Columbia', 'CA', 48.4284, -123.3656, 'America/Vancouver'],
    ['ca-ottawa', 'Ottawa', 'Ontario', 'CA', 45.4215, -75.6972, 'America/Toronto'],
    ['ca-calgary', 'Calgary', 'Alberta', 'CA', 51.0447, -114.0719, 'America/Edmonton'],
    ['ca-halifax', 'Halifax', 'Nova Scotia', 'CA', 44.6488, -63.5752, 'America/Halifax'],
    ['ca-st-johns', "St. John's", 'Newfoundland and Labrador', 'CA', 47.5615, -52.7126, 'America/St_Johns'],
    ['mx-mexico-city', 'Ciudad de México', 'CDMX', 'MX', 19.4326, -99.1332, 'America/Mexico_City', ['Città del Messico', 'Mexico City']],
    ['mx-guadalajara', 'Guadalajara', 'Jalisco', 'MX', 20.6597, -103.3496, 'America/Mexico_City'],
    ['mx-cancun', 'Cancún', 'Quintana Roo', 'MX', 21.1619, -86.8515, 'America/Cancun'],
    ['cr-san-jose', 'San José', 'San José', 'CR', 9.9281, -84.0907, 'America/Costa_Rica'],
    ['pa-panama-city', 'Ciudad de Panamá', 'Panamá', 'PA', 8.9824, -79.5199, 'America/Panama', ['Panama City']],
    ['cu-havana', 'La Habana', 'La Habana', 'CU', 23.1136, -82.3666, 'America/Havana', ['Avana', 'Havana']],

    // ================= SUD AMERICA (emisfero sud + omonimie) =================
    ['br-sao-paulo', 'São Paulo', 'São Paulo', 'BR', -23.5505, -46.6333, 'America/Sao_Paulo', ['San Paolo', 'Sao Paulo']],
    ['br-rio-de-janeiro', 'Rio de Janeiro', 'Rio de Janeiro', 'BR', -22.9068, -43.1729, 'America/Sao_Paulo'],
    ['br-brasilia', 'Brasília', 'Distrito Federal', 'BR', -15.7975, -47.8919, 'America/Sao_Paulo'],
    ['br-salvador', 'Salvador', 'Bahia', 'BR', -12.9714, -38.5014, 'America/Bahia'],
    ['br-manaus', 'Manaus', 'Amazonas', 'BR', -3.1190, -60.0217, 'America/Manaus'],
    ['ar-buenos-aires', 'Buenos Aires', 'CABA', 'AR', -34.6037, -58.3816, 'America/Argentina/Buenos_Aires'],
    ['ar-cordoba', 'Córdoba', 'Córdoba', 'AR', -31.4201, -64.1888, 'America/Argentina/Cordoba'],
    ['ar-mendoza', 'Mendoza', 'Mendoza', 'AR', -32.8895, -68.8458, 'America/Argentina/Mendoza'],
    ['ar-ushuaia', 'Ushuaia', 'Tierra del Fuego', 'AR', -54.8019, -68.3030, 'America/Argentina/Ushuaia'],
    ['cl-santiago', 'Santiago', 'Región Metropolitana', 'CL', -33.4489, -70.6693, 'America/Santiago', ['Santiago del Cile']],
    ['cl-punta-arenas', 'Punta Arenas', 'Magallanes', 'CL', -53.1638, -70.9171, 'America/Punta_Arenas'],
    ['co-bogota', 'Bogotá', 'Cundinamarca', 'CO', 4.7110, -74.0721, 'America/Bogota'],
    ['co-medellin', 'Medellín', 'Antioquia', 'CO', 6.2442, -75.5812, 'America/Bogota'],
    ['pe-lima', 'Lima', 'Lima', 'PE', -12.0464, -77.0428, 'America/Lima'],
    ['pe-cusco', 'Cusco', 'Cusco', 'PE', -13.5319, -71.9675, 'America/Lima', ['Cuzco']],
    ['uy-montevideo', 'Montevideo', 'Montevideo', 'UY', -34.9011, -56.1645, 'America/Montevideo'],
    ['ec-quito', 'Quito', 'Pichincha', 'EC', -0.1807, -78.4678, 'America/Guayaquil'],
    ['ve-caracas', 'Caracas', 'Distrito Capital', 'VE', 10.4806, -66.9036, 'America/Caracas'],
    ['ve-valencia', 'Valencia', 'Carabobo', 'VE', 10.1620, -68.0077, 'America/Caracas'],

    // ================= ASIA =================
    ['jp-tokyo', 'Tokyo', 'Kantō', 'JP', 35.6762, 139.6503, 'Asia/Tokyo'],
    ['jp-osaka', 'Osaka', 'Kansai', 'JP', 34.6937, 135.5023, 'Asia/Tokyo'],
    ['jp-kyoto', 'Kyoto', 'Kansai', 'JP', 35.0116, 135.7681, 'Asia/Tokyo'],
    ['jp-sapporo', 'Sapporo', 'Hokkaidō', 'JP', 43.0618, 141.3545, 'Asia/Tokyo'],
    ['kr-seoul', 'Seoul', 'Seoul', 'KR', 37.5665, 126.9780, 'Asia/Seoul', ['Seul']],
    ['kr-busan', 'Busan', 'Yeongnam', 'KR', 35.1796, 129.0756, 'Asia/Seoul'],
    ['cn-beijing', 'Beijing', 'Beijing', 'CN', 39.9042, 116.4074, 'Asia/Shanghai', ['Pechino']],
    ['cn-shanghai', 'Shanghai', 'Shanghai', 'CN', 31.2304, 121.4737, 'Asia/Shanghai'],
    ['cn-shenzhen', 'Shenzhen', 'Guangdong', 'CN', 22.5431, 114.0579, 'Asia/Shanghai'],
    ['hk-hong-kong', 'Hong Kong', 'Hong Kong', 'HK', 22.3193, 114.1694, 'Asia/Hong_Kong'],
    ['tw-taipei', 'Taipei', 'Taipei', 'TW', 25.0330, 121.5654, 'Asia/Taipei'],
    ['sg-singapore', 'Singapore', 'Singapore', 'SG', 1.3521, 103.8198, 'Asia/Singapore'],
    ['th-bangkok', 'Bangkok', 'Bangkok', 'TH', 13.7563, 100.5018, 'Asia/Bangkok'],
    ['vn-hanoi', 'Hà Nội', 'Red River Delta', 'VN', 21.0285, 105.8542, 'Asia/Ho_Chi_Minh', ['Hanoi']],
    ['vn-ho-chi-minh', 'Ho Chi Minh City', 'Southeast', 'VN', 10.8231, 106.6297, 'Asia/Ho_Chi_Minh', ['Saigon']],
    ['id-jakarta', 'Jakarta', 'Java', 'ID', -6.2088, 106.8456, 'Asia/Jakarta', ['Giacarta']],
    ['id-denpasar', 'Denpasar', 'Bali', 'ID', -8.6705, 115.2126, 'Asia/Makassar', ['Bali']],
    ['my-kuala-lumpur', 'Kuala Lumpur', 'Federal Territory', 'MY', 3.1390, 101.6869, 'Asia/Kuala_Lumpur'],
    ['ph-manila', 'Manila', 'Metro Manila', 'PH', 14.5995, 120.9842, 'Asia/Manila'],
    ['in-new-delhi', 'New Delhi', 'Delhi', 'IN', 28.6139, 77.2090, 'Asia/Kolkata', ['Nuova Delhi', 'Delhi']],
    ['in-mumbai', 'Mumbai', 'Maharashtra', 'IN', 19.0760, 72.8777, 'Asia/Kolkata', ['Bombay']],
    ['in-bengaluru', 'Bengaluru', 'Karnataka', 'IN', 12.9716, 77.5946, 'Asia/Kolkata', ['Bangalore']],
    ['ae-dubai', 'Dubai', 'Dubai', 'AE', 25.2048, 55.2708, 'Asia/Dubai'],
    ['ae-abu-dhabi', 'Abu Dhabi', 'Abu Dhabi', 'AE', 24.4539, 54.3773, 'Asia/Dubai'],
    ['qa-doha', 'Doha', 'Doha', 'QA', 25.2854, 51.5310, 'Asia/Qatar'],
    ['sa-riyadh', 'Riyadh', 'Riyadh', 'SA', 24.7136, 46.6753, 'Asia/Riyadh', ['Riad']],
    ['il-jerusalem', 'Jerusalem', 'Jerusalem', 'IL', 31.7683, 35.2137, 'Asia/Jerusalem', ['Gerusalemme']],
    ['il-tel-aviv', 'Tel Aviv', 'Tel Aviv', 'IL', 32.0853, 34.7818, 'Asia/Jerusalem'],
    ['jo-amman', 'Amman', 'Amman', 'JO', 31.9454, 35.9284, 'Asia/Amman'],
    ['lb-beirut', 'Beirut', 'Beirut', 'LB', 33.8938, 35.5018, 'Asia/Beirut'],
    ['lb-tripoli', 'Tripoli', 'North Lebanon', 'LB', 34.4367, 35.8497, 'Asia/Beirut'],

    // ================= AFRICA (incluse omonimie & emisfero sud) =================
    ['eg-cairo', 'Cairo', 'Cairo', 'EG', 30.0444, 31.2357, 'Africa/Cairo', ['Il Cairo']],
    ['eg-alexandria', 'Alexandria', 'Alexandria', 'EG', 31.2001, 29.9187, 'Africa/Cairo', ["Alessandria d'Egitto"]],
    ['ma-casablanca', 'Casablanca', 'Casablanca-Settat', 'MA', 33.5731, -7.5898, 'Africa/Casablanca'],
    ['ma-marrakech', 'Marrakech', 'Marrakech-Safi', 'MA', 31.6295, -7.9811, 'Africa/Casablanca', ['Marrakesh']],
    ['ma-rabat', 'Rabat', 'Rabat-Salé-Kénitra', 'MA', 34.0209, -6.8416, 'Africa/Casablanca'],
    ['tn-tunis', 'Tunis', 'Tunis', 'TN', 36.8065, 10.1815, 'Africa/Tunis', ['Tunisi']],
    ['dz-algiers', 'Alger', 'Alger', 'DZ', 36.7538, 3.0588, 'Africa/Algiers', ['Algeri', 'Algiers']],
    ['ly-tripoli', 'Tripoli', 'Tripolitania', 'LY', 32.8872, 13.1913, 'Africa/Tripoli'],
    ['za-cape-town', 'Cape Town', 'Western Cape', 'ZA', -33.9249, 18.4241, 'Africa/Johannesburg', ['Città del Capo']],
    ['za-johannesburg', 'Johannesburg', 'Gauteng', 'ZA', -26.2041, 28.0473, 'Africa/Johannesburg'],
    ['ke-nairobi', 'Nairobi', 'Nairobi', 'KE', -1.2921, 36.8219, 'Africa/Nairobi'],
    ['ng-lagos', 'Lagos', 'Lagos', 'NG', 6.5244, 3.3792, 'Africa/Lagos'],
    ['et-addis-ababa', 'Addis Ababa', 'Addis Ababa', 'ET', 9.0320, 38.7469, 'Africa/Addis_Ababa', ['Addis Abeba']],
    ['sn-dakar', 'Dakar', 'Dakar', 'SN', 14.7167, -17.4467, 'Africa/Dakar'],
    ['sc-victoria', 'Victoria', 'Mahé', 'SC', -4.6191, 55.4513, 'Indian/Mahe'],

    // ================= OCEANIA (emisfero sud + omonimie) =================
    ['au-sydney', 'Sydney', 'New South Wales', 'AU', -33.8688, 151.2093, 'Australia/Sydney'],
    ['au-melbourne', 'Melbourne', 'Victoria', 'AU', -37.8136, 144.9631, 'Australia/Melbourne'],
    ['au-brisbane', 'Brisbane', 'Queensland', 'AU', -27.4698, 153.0251, 'Australia/Brisbane'],
    ['au-perth', 'Perth', 'Western Australia', 'AU', -31.9505, 115.8605, 'Australia/Perth'],
    ['au-adelaide', 'Adelaide', 'South Australia', 'AU', -34.9285, 138.6007, 'Australia/Adelaide'],
    ['au-hobart', 'Hobart', 'Tasmania', 'AU', -42.8821, 147.3272, 'Australia/Hobart'],
    ['nz-auckland', 'Auckland', 'North Island', 'NZ', -36.8485, 174.7633, 'Pacific/Auckland'],
    ['nz-wellington', 'Wellington', 'North Island', 'NZ', -41.2865, 174.7762, 'Pacific/Auckland'],
    ['nz-christchurch', 'Christchurch', 'South Island', 'NZ', -43.5321, 172.6362, 'Pacific/Auckland']
  ];

  function normalizeSearchText(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[’'`´]/g, "'")
      .replace(/[-_.,()/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  const CITIES = [];
  const CITIES_BY_ID = new Map();
  const NAME_FREQUENCY = new Map();

  for (let i = 0; i < RAW_CITIES.length; i++) {
    const row = RAW_CITIES[i];
    const id = row[0];
    const name = row[1];
    const region = row[2];
    const countryCode = row[3];
    const lat = row[4];
    const lon = row[5];
    const tz = row[6];
    const aliases = Array.isArray(row[7]) ? row[7].slice() : [];
    const countryObj = COUNTRIES[countryCode] || { it: countryCode, en: countryCode };

    const normName = normalizeSearchText(name);
    NAME_FREQUENCY.set(normName, (NAME_FREQUENCY.get(normName) || 0) + 1);

    const city = Object.freeze({
      id,
      name,
      region,
      countryCode,
      countryIt: countryObj.it,
      countryEn: countryObj.en,
      lat,
      lon,
      tz,
      aliases: Object.freeze(aliases),
      _normName: normName,
      _normAliases: Object.freeze(aliases.map(normalizeSearchText)),
      _normRegion: normalizeSearchText(region),
      _normCountryIt: normalizeSearchText(countryObj.it),
      _normCountryEn: normalizeSearchText(countryObj.en)
    });

    CITIES.push(city);
    CITIES_BY_ID.set(id, city);
  }
  Object.freeze(CITIES);

  function isHomonymName(name) {
    return (NAME_FREQUENCY.get(normalizeSearchText(name)) || 0) > 1;
  }

  function getHomonymGroups() {
    const groups = new Map();
    for (let i = 0; i < CITIES.length; i++) {
      const c = CITIES[i];
      if ((NAME_FREQUENCY.get(c._normName) || 0) > 1) {
        if (!groups.has(c._normName)) groups.set(c._normName, []);
        groups.get(c._normName).push(c);
      }
    }
    return groups;
  }

  /**
   * Formatta l'etichetta leggibile della città; per le omonimie include sempre
   * regione/stato + paese così da disambiguarle senza ambiguità.
   */
  function formatCityLabel(city, lang) {
    if (!city) return '';
    const code = String(lang || 'it').toLowerCase().split(/[-_]/)[0];
    let country = '';
    if (code === 'it') {
      country = city.countryIt || city.countryCode;
    } else if (code === 'en') {
      country = city.countryEn || city.countryCode;
    } else {
      try {
        if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function' && city.countryCode) {
          country = new Intl.DisplayNames([code], { type: 'region' }).of(city.countryCode) || '';
        }
      } catch (_) {}
      if (!country) country = city.countryEn || city.countryIt || city.countryCode;
    }
    const showRegion = Boolean(city.region && (isHomonymName(city.name) || normalizeSearchText(city.region) !== normalizeSearchText(city.name)));
    if (showRegion) {
      return `${city.name} (${city.region}, ${country})`;
    }
    return `${city.name} (${country})`;
  }

  function getCityById(id) {
    if (typeof id !== 'string') return null;
    return CITIES_BY_ID.get(id.trim()) || null;
  }

  function validateCityRecord(city) {
    if (!city || typeof city !== 'object') return false;
    if (typeof city.id !== 'string' || !city.id.trim()) return false;
    if (typeof city.name !== 'string' || !city.name.trim()) return false;
    if (typeof city.lat !== 'number' || !Number.isFinite(city.lat) || city.lat < -90 || city.lat > 90) return false;
    if (typeof city.lon !== 'number' || !Number.isFinite(city.lon) || city.lon < -180 || city.lon > 180) return false;
    if (typeof city.tz !== 'string' || !city.tz.trim()) return false;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: city.tz });
    } catch (_) {
      return false;
    }
    return true;
  }

  /**
   * Ricerca offline accent-insensitive con ranking per pertinenza e gestione omonimie.
   * Supporta anche query composite come "cordoba argentina", "london ontario", "san jose california".
   */
  function searchCities(query, options) {
    const opts = (options && typeof options === 'object') ? options : {};
    const rawLang = typeof opts.lang === 'string' ? opts.lang.trim().toLowerCase().split(/[-_]/)[0] : '';
    const normCode = (globalThis.AppI18n && typeof globalThis.AppI18n.normalizeCode === 'function')
      ? globalThis.AppI18n.normalizeCode(rawLang)
      : (['it', 'en', 'es', 'fr', 'de'].includes(rawLang) ? rawLang : '');
    const lang = (normCode && normCode !== 'auto') ? normCode : 'it';
    const limit = Math.max(1, Math.min(100, Number(opts.limit) || 20));
    const countryFilter = typeof opts.countryCode === 'string' && opts.countryCode.trim()
      ? opts.countryCode.trim().toUpperCase()
      : null;

    const q = normalizeSearchText(query);
    if (!q) {
      const base = countryFilter ? CITIES.filter(c => c.countryCode === countryFilter) : CITIES;
      return base.slice(0, limit).map(city => ({
        ...city,
        displayLabel: formatCityLabel(city, lang),
        isHomonym: isHomonymName(city.name)
      }));
    }

    const tokens = q.split(' ').filter(Boolean);
    const scored = [];

    for (let i = 0; i < CITIES.length; i++) {
      const c = CITIES[i];
      if (countryFilter && c.countryCode !== countryFilter) continue;

      let score = 0;
      const fullHaystack = `${c._normName} ${c._normAliases.join(' ')} ${c._normRegion} ${c._normCountryIt} ${c._normCountryEn} ${c.countryCode.toLowerCase()}`;

      if (c._normName === q) {
        score = 1000;
      } else if (c._normAliases.includes(q)) {
        score = 950;
      } else if (c._normName.startsWith(q)) {
        score = 850;
      } else if (c._normAliases.some(a => a.startsWith(q))) {
        score = 800;
      } else if (c._normName.includes(q)) {
        score = 700;
      } else if (c._normAliases.some(a => a.includes(q))) {
        score = 650;
      } else if (tokens.length > 1 && tokens.every(tk => fullHaystack.includes(tk))) {
        // Query disambiguata (es. "cordoba argentina", "san jose costa rica", "london ontario")
        const nameMatchesFirst = c._normName.includes(tokens[0]) || c._normAliases.some(a => a.includes(tokens[0]));
        score = nameMatchesFirst ? 780 : 520;
      } else if (c._normRegion.startsWith(q) || c._normCountryIt.startsWith(q) || c._normCountryEn.startsWith(q)) {
        score = 450;
      } else if (c._normRegion.includes(q) || c._normCountryIt.includes(q) || c._normCountryEn.includes(q)) {
        score = 350;
      }

      if (score > 0) {
        // Leggero tie-breaker per lingua utente e ordine catalogo
        if (lang === 'it' && c.countryCode === 'IT') score += 5;
        scored.push({ city: c, score, idx: i });
      }
    }

    scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));

    return scored.slice(0, limit).map(({ city }) => ({
      ...city,
      displayLabel: formatCityLabel(city, lang),
      isHomonym: isHomonymName(city.name)
    }));
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371.0;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /**
   * Trova la città del catalogo più vicina a coordinate geografiche date (100% offline).
   */
  function findNearestCity(lat, lon, maxDistanceKm) {
    const nLat = Number(lat);
    const nLon = Number(lon);
    if (!Number.isFinite(nLat) || !Number.isFinite(nLon)) return null;
    const maxKm = Number.isFinite(Number(maxDistanceKm)) ? Number(maxDistanceKm) : Infinity;

    let bestCity = null;
    let bestDist = Infinity;
    for (let i = 0; i < CITIES.length; i++) {
      const c = CITIES[i];
      const d = haversineKm(nLat, nLon, c.lat, c.lon);
      if (d < bestDist) {
        bestDist = d;
        bestCity = c;
      }
    }
    if (!bestCity || bestDist > maxKm) return null;
    return { city: bestCity, distanceKm: Math.round(bestDist * 10) / 10 };
  }

  return {
    VERSION: '1.0.0',
    COUNT: CITIES.length,
    CITIES,
    normalizeSearchText,
    isHomonymName,
    getHomonymGroups,
    formatCityLabel,
    getCityById,
    validateCityRecord,
    searchCities,
    findNearestCity
  };
});
