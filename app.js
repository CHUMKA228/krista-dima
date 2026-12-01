(() => {
  'use strict';

  /* ================= Настройки и утилиты ================= */
  const LS_PLACES = 'krista_dima_places_v4';
  const LS_DATE = 'krista_dima_start_date_v1';
  const LS_THEME = 'krista_dima_theme';

  const IMG_DAY = 'https://unpkg.com/three-globe/example/img/earth-day.jpg';
  const IMG_NIGHT = 'https://unpkg.com/three-globe/example/img/earth-night.jpg';
  const IMG_BUMP = 'https://unpkg.com/three-globe/example/img/earth-topology.png';
  const GEOJSON_URLS = [
    'https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@master/geojson/ne_110m_admin_0_countries.geojson',
    'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson',
    'https://unpkg.com/globe.gl/example/datasets/ne_110m_admin_0_countries.geojson'
  ];

  const $ = (id) => document.getElementById(id);
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/ё/g, 'е');
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
  const escapeHTML = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };

  function pluralize(n, forms) {
    const n100 = Math.abs(n) % 100;
    const n10 = n100 % 10;
    if (n100 > 10 && n100 < 20) return forms[2];
    if (n10 > 1 && n10 < 5) return forms[1];
    if (n10 === 1) return forms[0];
    return forms[2];
  }

  /* ================= Состояние ================= */
  let places = [];
  let photos = []; // { id, country, city, blob, url }
  let activeCountry = null;
  let activeCity = null;
  let theme = lsGet(LS_THEME) === 'dark' ? 'dark' : 'light';
  let globe = null;
  let hoverPoly = null;
  let lightboxList = [];
  let lightboxIndex = 0;
  let mode = 'cloud';
  let canUpload = true;

  const findPlace = (country, city) =>
    places.find((p) => norm(p.country) === norm(country) && norm(p.city) === norm(city));
  const photosOf = (country, city) =>
    photos.filter((p) => norm(p.country) === norm(country) && (city == null || norm(p.city) === norm(city)));

  /* ================= Страны (русские названия) ================= */
  const NAME_OVERRIDE = { US: 'США', GB: 'Великобритания', AE: 'ОАЭ', KR: 'Южная Корея', KP: 'Северная Корея', CZ: 'Чехия' };
  const NOT_COUNTRIES = new Set(['EU', 'UN', 'EZ', 'QO', 'XA', 'XB', 'ZZ', 'AC', 'CP', 'DG', 'EA', 'IC', 'TA']);
  const countries = []; // { code, name }
  const nameToCode = new Map(); // norm(name) -> code
  const codeToName = new Map();

  (function buildCountries() {
    let dn = null;
    try { dn = new Intl.DisplayNames(['ru'], { type: 'region', fallback: 'none' }); } catch (e) { /* старый браузер */ }
    if (!dn) return;
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (const a of A) {
      for (const b of A) {
        const code = a + b;
        if (NOT_COUNTRIES.has(code)) continue;
        let name;
        try { name = dn.of(code); } catch (e) { name = null; }
        if (!name || name === code) continue;
        name = NAME_OVERRIDE[code] || name;
        countries.push({ code, name });
        nameToCode.set(norm(name), code);
        codeToName.set(code, name);
      }
    }
    countries.sort((x, y) => x.name.localeCompare(y.name, 'ru'));
    nameToCode.set('сша', 'US');
    nameToCode.set('америка', 'US');
    nameToCode.set('англия', 'GB');
    nameToCode.set('великобритания', 'GB');
    nameToCode.set('эмираты', 'AE');
    nameToCode.set('корея', 'KR');
  })();

  function canonicalCountry(input) {
    const code = nameToCode.get(norm(input));
    return code && codeToName.get(code) ? codeToName.get(code) : input.trim();
  }
  const countryCode = (name) => nameToCode.get(norm(name)) || null;

  function featureCode(f) {
    const p = f.properties || {};
    for (const k of ['ISO_A2_EH', 'ISO_A2', 'WB_A2']) {
      if (p[k] && p[k] !== '-99') return p[k];
    }
    return null;
  }
  function featureName(f) {
    const code = featureCode(f);
    if (code && codeToName.has(code)) return codeToName.get(code);
    const p = f.properties || {};
    return p.NAME_RU || p.NAME || p.ADMIN || 'Страна';
  }

  const countryCenters = {}; // code -> {lat,lng} (запасной вариант, если геокодер недоступен)
  function bboxCenter(geom) {
    let minX = 180, maxX = -180, minY = 90, maxY = -90;
    (function walk(c) {
      if (typeof c[0] === 'number') {
        if (c[0] < minX) minX = c[0];
        if (c[0] > maxX) maxX = c[0];
        if (c[1] < minY) minY = c[1];
        if (c[1] > maxY) maxY = c[1];
      } else c.forEach(walk);
    })(geom.coordinates);
    return { lat: (minY + maxY) / 2, lng: (minX + maxX) / 2 };
  }

  /* ================= Тема ================= */
  function applyTheme(t) {
    theme = t;
    document.documentElement.setAttribute('data-theme', t);
    lsSet(LS_THEME, t);
    const btn = $('themeToggle');
    btn.textContent = t === 'light' ? '🌙' : '☀️';
    btn.title = t === 'light' ? 'Тёмная тема' : 'Светлая тема';
    if (globe) styleGlobe();
  }
  $('themeToggle').onclick = () => applyTheme(theme === 'light' ? 'dark' : 'light');

  /* ================= Supabase: общая база и фото ================= */
  const SUPABASE_URL = 'https://urgujyzifskcwxspdljv.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_yhJf64ljUuDQTcYRmMRrtw_1P12qeXP';
  const BUCKET = 'photos';
  const SIGN_TTL = 60 * 60 * 24 * 7;
  const sb = window.supabase && window.supabase.createClient
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY)
    : null;
  let channel = null;
  let reloadTimer = null;

  function refreshAll() {
    refreshGlobe();
    if (!countryPanel.classList.contains('hidden') && activeCountry) renderCities();
    if (!cityPanel.classList.contains('hidden') && activeCity) renderPhotos();
  }

  async function loadAll() {
    const [pl, ph] = await Promise.all([
      sb.from('places').select('*').order('created_at'),
      sb.from('photos').select('*').order('created_at')
    ]);
    if (pl.error || ph.error) {
      $('placesCount').textContent = 'Не удалось загрузить альбом — обновите страницу';
      return;
    }
    places = pl.data.map((p) => ({ id: p.id, country: p.country, city: p.city, lat: p.lat, lng: p.lng }));
    const urls = {};
    if (ph.data.length) {
      const { data } = await sb.storage.from(BUCKET).createSignedUrls(ph.data.map((x) => x.path), SIGN_TTL);
      (data || []).forEach((x) => { if (x.signedUrl) urls[x.path] = x.signedUrl; });
    }
    photos = ph.data.map((x) => ({
      id: x.id, country: x.country, city: x.city, path: x.path,
      ts: Date.parse(x.created_at), url: urls[x.path] || ''
    }));
    refreshAll();
  }

  function scheduleReload() {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(loadAll, 400);
  }

  function subscribeRealtime() {
    if (channel) return;
    channel = sb.channel('album')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'places' }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'photos' }, scheduleReload)
      .subscribe();
    setInterval(loadAll, 60000); // запасной вариант, если realtime выключен
  }

  async function addPlaceRecord(place) {
    const { data, error } = await sb.from('places')
      .insert({ country: place.country, city: place.city, lat: place.lat, lng: place.lng })
      .select().single();
    if (error) {
      if (error.code === '23505') { // такое место уже есть (его добавила вторая половинка)
        await loadAll();
        const ex = findPlace(place.country, place.city);
        if (ex) { place.id = ex.id; return; }
      }
      throw error;
    }
    place.id = data.id;
    if (!findPlace(place.country, place.city)) places.push(place);
  }

  async function addPhotoRecord(place, blob) {
    const path = uid() + '.jpg';
    const up = await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg' });
    if (up.error) throw up.error;
    const ins = await sb.from('photos').insert({ country: place.country, city: place.city, path }).select().single();
    if (ins.error) {
      await sb.storage.from(BUCKET).remove([path]);
      throw ins.error;
    }
    const signed = await sb.storage.from(BUCKET).createSignedUrl(path, SIGN_TTL);
    photos.push({
      id: ins.data.id, country: place.country, city: place.city, path,
      ts: Date.now(), url: signed.data ? signed.data.signedUrl : ''
    });
    return true;
  }

  async function removePhoto(ph) {
    const del = await sb.from('photos').delete().eq('id', ph.id);
    if (del.error) throw del.error;
    await sb.storage.from(BUCKET).remove([ph.path]);
    photos = photos.filter((x) => x.id !== ph.id);
  }

  async function removePlace(country, city) {
    for (const ph of photosOf(country, city)) await removePhoto(ph);
    const del = await sb.from('places').delete().eq('country', country).eq('city', city);
    if (del.error) throw del.error;
    places = places.filter((p) => !(norm(p.country) === norm(country) && norm(p.city) === norm(city)));
  }

  /* ================= Сжатие фото ================= */
  function compress(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        c.toBlob((b) => { URL.revokeObjectURL(url); b ? resolve(b) : reject(new Error('blob')); }, 'image/jpeg', 0.82);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
      img.src = url;
    });
  }

  /* ================= Геокодинг ================= */
  // Встроенная база популярных городов: работает без интернета. [город, код страны, широта, долгота]
  const CITY_DB = [
    ['Москва','RU',55.7558,37.6173],['Санкт-Петербург','RU',59.9343,30.3351],['Питер','RU',59.9343,30.3351],['Казань','RU',55.7963,49.1088],
    ['Сочи','RU',43.5855,39.7231],['Екатеринбург','RU',56.8389,60.6057],['Новосибирск','RU',55.0084,82.9357],['Нижний Новгород','RU',56.2965,43.9361],
    ['Калининград','RU',54.7104,20.4522],['Владивосток','RU',43.1155,131.8855],['Краснодар','RU',45.0355,38.9753],['Самара','RU',53.1959,50.1002],
    ['Уфа','RU',54.7388,55.9721],['Ростов-на-Дону','RU',47.2357,39.7015],['Мурманск','RU',68.9585,33.0827],['Байкал','RU',53.5587,108.1650],
    ['Минск','BY',53.9006,27.5590],['Киев','UA',50.4501,30.5234],['Одесса','UA',46.4825,30.7233],['Львов','UA',49.8397,24.0297],
    ['Астана','KZ',51.1694,71.4491],['Алматы','KZ',43.2389,76.8897],['Тбилиси','GE',41.7151,44.8271],['Батуми','GE',41.6168,41.6367],
    ['Ереван','AM',40.1792,44.4991],['Баку','AZ',40.4093,49.8671],['Ташкент','UZ',41.2995,69.2401],['Самарканд','UZ',39.6270,66.9750],
    ['Париж','FR',48.8566,2.3522],['Ницца','FR',43.7102,7.2620],['Лион','FR',45.7640,4.8357],['Марсель','FR',43.2965,5.3698],
    ['Рим','IT',41.9028,12.4964],['Милан','IT',45.4642,9.1900],['Венеция','IT',45.4408,12.3155],['Флоренция','IT',43.7696,11.2558],
    ['Неаполь','IT',40.8518,14.2681],['Верона','IT',45.4384,10.9916],['Болонья','IT',44.4949,11.3426],
    ['Барселона','ES',41.3874,2.1686],['Мадрид','ES',40.4168,-3.7038],['Севилья','ES',37.3891,-5.9845],['Валенсия','ES',39.4699,-0.3763],
    ['Малага','ES',36.7213,-4.4214],['Пальма','ES',39.5696,2.6502],['Лиссабон','PT',38.7223,-9.1393],['Порту','PT',41.1579,-8.6291],
    ['Берлин','DE',52.5200,13.4050],['Мюнхен','DE',48.1351,11.5820],['Гамбург','DE',53.5511,9.9937],['Кёльн','DE',50.9375,6.9603],['Франкфурт','DE',50.1109,8.6821],
    ['Лондон','GB',51.5074,-0.1278],['Эдинбург','GB',55.9533,-3.1883],['Манчестер','GB',53.4808,-2.2426],['Дублин','IE',53.3498,-6.2603],
    ['Амстердам','NL',52.3676,4.9041],['Брюссель','BE',50.8503,4.3517],['Брюгге','BE',51.2093,3.2247],['Цюрих','CH',47.3769,8.5417],['Женева','CH',46.2044,6.1432],
    ['Вена','AT',48.2082,16.3738],['Зальцбург','AT',47.8095,13.0550],['Прага','CZ',50.0755,14.4378],['Карловы Вары','CZ',50.2319,12.8720],
    ['Будапешт','HU',47.4979,19.0402],['Варшава','PL',52.2297,21.0122],['Краков','PL',50.0647,19.9450],['Гданьск','PL',54.3520,18.6466],
    ['Стокгольм','SE',59.3293,18.0686],['Осло','NO',59.9139,10.7522],['Копенгаген','DK',55.6761,12.5683],['Хельсинки','FI',60.1699,24.9384],
    ['Рейкьявик','IS',64.1466,-21.9426],['Таллин','EE',59.4370,24.7536],['Рига','LV',56.9496,24.1052],['Вильнюс','LT',54.6872,25.2797],
    ['Афины','GR',37.9838,23.7275],['Салоники','GR',40.6401,22.9444],['Санторини','GR',36.3932,25.4615],['Крит','GR',35.2401,24.8093],['Родос','GR',36.4341,28.2176],
    ['Стамбул','TR',41.0082,28.9784],['Анкара','TR',39.9334,32.8597],['Анталья','TR',36.8969,30.7133],['Анталия','TR',36.8969,30.7133],
    ['Бодрум','TR',37.0344,27.4305],['Мармарис','TR',36.8550,28.2740],['Аланья','TR',36.5438,31.9998],['Кемер','TR',36.5987,30.5605],
    ['Белек','TR',36.8626,31.0553],['Сиде','TR',36.7675,31.3892],['Каппадокия','TR',38.6431,34.8289],
    ['Никосия','CY',35.1856,33.3823],['Лимассол','CY',34.6786,33.0413],['Пафос','CY',34.7720,32.4297],['Ларнака','CY',34.9229,33.6233],['Айя-Напа','CY',34.9823,34.0000],
    ['Будва','ME',42.2864,18.8400],['Котор','ME',42.4247,18.7712],['Подгорица','ME',42.4304,19.2594],['Белград','RS',44.7866,20.4489],
    ['Загреб','HR',45.8150,15.9819],['Дубровник','HR',42.6507,18.0944],['Сплит','HR',43.5081,16.4402],['Любляна','SI',46.0569,14.5058],
    ['Бухарест','RO',44.4268,26.1025],['София','BG',42.6977,23.3219],['Варна','BG',43.2141,27.9147],['Тирана','AL',41.3275,19.8187],
    ['Валлетта','MT',35.8989,14.5146],['Дубай','AE',25.2048,55.2708],['Абу-Даби','AE',24.4539,54.3773],['Шарджа','AE',25.3463,55.4209],
    ['Доха','QA',25.2854,51.5310],['Эр-Рияд','SA',24.7136,46.6753],['Тель-Авив','IL',32.0853,34.7818],['Иерусалим','IL',31.7683,35.2137],
    ['Каир','EG',30.0444,31.2357],['Шарм-эль-Шейх','EG',27.9158,34.3300],['Хургада','EG',27.2579,33.8116],['Луксор','EG',25.6872,32.6396],
    ['Марракеш','MA',31.6295,-7.9811],['Касабланка','MA',33.5731,-7.5898],['Тунис','TN',36.8065,10.1815],['Кейптаун','ZA',-33.9249,18.4241],
    ['Занзибар','TZ',-6.1659,39.2026],['Найроби','KE',-1.2921,36.8219],['Маэ','SC',-4.6796,55.4920],['Мале','MV',4.1755,73.5093],
    ['Бангкок','TH',13.7563,100.5018],['Пхукет','TH',7.8804,98.3923],['Паттайя','TH',12.9236,100.8825],['Чиангмай','TH',18.7883,98.9853],['Самуи','TH',9.5120,100.0136],
    ['Бали','ID',-8.4095,115.1889],['Денпасар','ID',-8.6705,115.2126],['Джакарта','ID',-6.2088,106.8456],['Сингапур','SG',1.3521,103.8198],
    ['Куала-Лумпур','MY',3.1390,101.6869],['Ханой','VN',21.0278,105.8342],['Хошимин','VN',10.8231,106.6297],['Нячанг','VN',12.2388,109.1967],['Дананг','VN',16.0544,108.2022],
    ['Манила','PH',14.5995,120.9842],['Сеул','KR',37.5665,126.9780],['Токио','JP',35.6762,139.6503],['Киото','JP',35.0116,135.7681],['Осака','JP',34.6937,135.5023],
    ['Пекин','CN',39.9042,116.4074],['Шанхай','CN',31.2304,121.4737],['Гонконг','HK',22.3193,114.1694],['Тайбэй','TW',25.0330,121.5654],
    ['Дели','IN',28.6139,77.2090],['Мумбаи','IN',19.0760,72.8777],['Гоа','IN',15.2993,74.1240],['Катманду','NP',27.7172,85.3240],['Коломбо','LK',6.9271,79.8612],
    ['Нью-Йорк','US',40.7128,-74.0060],['Лос-Анджелес','US',34.0522,-118.2437],['Лас-Вегас','US',36.1699,-115.1398],['Сан-Франциско','US',37.7749,-122.4194],
    ['Майами','US',25.7617,-80.1918],['Чикаго','US',41.8781,-87.6298],['Вашингтон','US',38.9072,-77.0369],['Бостон','US',42.3601,-71.0589],
    ['Торонто','CA',43.6532,-79.3832],['Ванкувер','CA',49.2827,-123.1207],['Монреаль','CA',45.5017,-73.5673],['Канкун','MX',21.1619,-86.8515],
    ['Мехико','MX',19.4326,-99.1332],['Гавана','CU',23.1136,-82.3666],['Варадеро','CU',23.1390,-81.2860],['Пунта-Кана','DO',18.5601,-68.3725],
    ['Рио-де-Жанейро','BR',-22.9068,-43.1729],['Сан-Паулу','BR',-23.5505,-46.6333],['Буэнос-Айрес','AR',-34.6037,-58.3816],['Лима','PE',-12.0464,-77.0428],
    ['Куско','PE',-13.5319,-71.9675],['Сантьяго','CL',-33.4489,-70.6693],['Богота','CO',4.7110,-74.0721],['Сидней','AU',-33.8688,151.2093],
    ['Мельбурн','AU',-37.8136,144.9631],['Окленд','NZ',-36.8509,174.7645]
  ];
  // Приблизительные центры стран (запасной вариант)
  const COUNTRY_CENTER = {
    RU:[61.5,90],BY:[53.7,27.9],UA:[49,31],KZ:[48,67],GE:[42.3,43.4],AM:[40.1,45],AZ:[40.4,47.6],UZ:[41.4,64.5],FR:[46.6,2.3],IT:[42.8,12.6],
    ES:[40.2,-3.7],PT:[39.6,-8],DE:[51.1,10.4],GB:[54,-2.5],IE:[53.2,-8],NL:[52.2,5.3],BE:[50.6,4.7],CH:[46.8,8.2],AT:[47.5,14.5],CZ:[49.8,15.5],
    HU:[47.2,19.5],PL:[52,19.4],SE:[62,15],NO:[62,9],DK:[56,10],FI:[64,26],IS:[64.9,-18.6],EE:[58.7,25.5],LV:[56.9,24.9],LT:[55.3,23.9],
    GR:[39,22],TR:[39,35],CY:[35,33],ME:[42.7,19.3],RS:[44,21],HR:[45.1,15.2],SI:[46.1,14.8],RO:[45.9,25],BG:[42.7,25.5],AL:[41,20],MT:[35.9,14.4],
    AE:[24,54],QA:[25.3,51.2],SA:[24,45],IL:[31.5,34.9],EG:[26.8,30.8],MA:[31.8,-7.1],TN:[34,9.5],ZA:[-29,24],TZ:[-6.4,34.9],KE:[0,38],SC:[-4.7,55.5],MV:[3.2,73.2],
    TH:[15.9,100.9],ID:[-2.5,118],SG:[1.35,103.8],MY:[4.2,102],VN:[14,108],PH:[12.9,122],KR:[36.5,127.8],JP:[36.2,138.3],CN:[35,103],HK:[22.3,114.2],TW:[23.7,121],
    IN:[21,78],NP:[28.4,84],LK:[7.9,80.8],US:[39.8,-98.6],CA:[56,-106],MX:[23.6,-102.5],CU:[21.5,-79.5],DO:[18.7,-70.2],BR:[-14.2,-51.9],AR:[-38.4,-63.6],
    PE:[-9.2,-75],CL:[-35.7,-71.5],CO:[4.6,-74.3],AU:[-25.3,133.8],NZ:[-41,174]
  };

  function parseCoords(text) {
    const m = String(text || '').replace(',', '.').match(/(-?\d+(?:\.\d+)?)[\s;,]+(-?\d+(?:\.\d+)?)/);
    if (!m) return null;
    const lat = parseFloat(m[1]);
    const lng = parseFloat(m[2]);
    return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
  }

  async function fetchJSON(url, ms) {
    const ctrl = window.AbortController ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), ms || 6000) : null;
    try {
      const res = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
      return await res.json();
    } finally { if (timer) clearTimeout(timer); }
  }

  async function geocode(city, country) {
    const code = countryCode(country);
    const c = norm(city);

    // 1. встроенная база (без интернета)
    const hit = CITY_DB.find((x) => norm(x[0]) === c && (!code || x[1] === code));
    if (hit) return { lat: hit[2], lng: hit[3] };

    // 2. Open-Meteo (поддерживает русские названия)
    try {
      const d = await fetchJSON('https://geocoding-api.open-meteo.com/v1/search?count=10&language=ru&format=json&name=' + encodeURIComponent(city));
      const list = (d && d.results) || [];
      const r = list.find((x) => !code || x.country_code === code) || (code ? null : list[0]);
      if (r) return { lat: r.latitude, lng: r.longitude };
    } catch (e) { /* дальше */ }

    // 3. Nominatim (OpenStreetMap)
    try {
      let url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=ru&q=' + encodeURIComponent(city + ', ' + country);
      if (code) url += '&countrycodes=' + code.toLowerCase();
      const d = await fetchJSON(url);
      if (d && d.length) return { lat: parseFloat(d[0].lat), lng: parseFloat(d[0].lon) };
    } catch (e) { /* дальше */ }

    return null;
  }

  /* ================= Глобус ================= */
  const viz = $('globeViz');
  const visitedCodes = new Set();

  const capColor = (d) => {
    const code = featureCode(d);
    const hover = d === hoverPoly;
    const visited = code && visitedCodes.has(code);
    if (theme === 'light') {
      if (hover) return 'rgba(224, 81, 138, 0.38)';
      if (visited) return 'rgba(224, 81, 138, 0.22)';
      return 'rgba(255, 255, 255, 0.01)';
    }
    if (hover) return 'rgba(213, 165, 255, 0.35)';
    if (visited) return 'rgba(255, 140, 175, 0.25)';
    return 'rgba(255, 255, 255, 0.02)';
  };
  const sideColor = () => (theme === 'light' ? 'rgba(224, 81, 138, 0.10)' : 'rgba(213, 165, 255, 0.08)');
  const strokeColor = () => (theme === 'light' ? 'rgba(70, 40, 100, 0.35)' : 'rgba(213, 165, 255, 0.25)');
  const polyAlt = (d) => (d === hoverPoly ? 0.02 : 0.006);

  /* Нарисованная карта: работает без интернета, если настоящие текстуры недоступны */
  const LAND = [
    [[-168,66],[-162,70],[-156,71],[-141,70],[-128,70],[-115,68],[-95,72],[-85,69],[-82,64],[-93,60],[-94,57],[-85,55],[-79,52],[-78,58],[-77,62],[-70,60],[-65,60],[-61,56],[-56,52],[-60,47],[-66,45],[-70,43],[-70,41],[-74,40],[-76,37],[-76,34],[-81,31],[-80,26],[-81,25],[-83,29],[-85,30],[-89,30],[-94,29],[-97,26],[-97,22],[-95,19],[-91,19],[-90,21],[-87,21],[-88,16],[-84,15],[-83,10],[-80,9],[-77,8],[-79,7],[-82,8],[-86,11],[-88,13],[-92,14],[-97,16],[-105,20],[-109,26],[-114,31],[-117,33],[-121,35],[-124,40],[-124,46],[-125,49],[-130,54],[-134,58],[-140,60],[-148,60],[-153,58],[-158,57],[-164,55],[-158,58],[-162,60],[-165,62]],
    [[-73,78],[-60,82],[-30,83],[-20,80],[-20,72],[-24,69],[-40,65],[-44,60],[-50,62],[-54,67],[-58,75]],
    [[-77,8],[-72,12],[-64,10],[-58,7],[-52,5],[-50,0],[-44,-2],[-35,-5],[-35,-9],[-39,-15],[-41,-22],[-48,-26],[-53,-34],[-58,-38],[-62,-40],[-65,-45],[-68,-52],[-70,-55],[-74,-51],[-73,-42],[-72,-30],[-71,-18],[-76,-14],[-81,-6],[-80,-1],[-78,3]],
    [[-9,37],[-9,43],[-2,43.5],[-1,46],[-4,48],[2,51],[5,53],[8,54],[9,57],[11,55],[13,54],[19,54.5],[21,57],[24,59],[30,60],[23,60],[21,63],[25,65],[22,66],[17,62],[19,60],[16,56],[12,56],[11,59],[6,58],[5,62],[14,67],[20,70],[28,71],[40,67],[44,68],[60,69],[70,73],[80,73],[100,77],[112,74],[130,71],[150,71],[170,70],[180,69],[180,65],[177,62],[170,60],[163,58],[160,53],[156,51],[155,57],[143,59],[137,54],[141,52],[140,48],[135,43],[130,42],[128,39],[129,35],[126,35],[126,38],[122,40],[121,37],[119,35],[122,30],[120,26],[116,23],[110,21],[108,22],[106,19],[109,15],[109,11],[105,9],[103,10],[100,13],[100,9],[104,2],[101,3],[98,8],[98,15],[94,17],[91,22],[87,21],[80,16],[80,10],[77,8],[73,16],[72,21],[67,24],[62,25],[57,26],[56,27],[52,28],[48,30],[50,26],[52,24],[56,24],[58,22],[55,17],[44,12],[43,16],[35,28],[34,31],[36,36],[30,36],[27,37],[24,38],[23,37],[21,39],[19,42],[16,44],[13,45],[12,44],[16,41],[16,38],[12,42],[10,44],[8,44],[3,43],[0,40],[-1,37],[-5,36]],
    [[-17,21],[-16,28],[-10,30],[-6,36],[10,37],[11,33],[20,31],[32,31],[34,28],[38,20],[43,12],[51,12],[48,5],[41,-2],[40,-10],[40,-15],[35,-24],[32,-29],[27,-34],[20,-35],[18,-32],[12,-18],[13,-10],[9,-1],[9,4],[4,6],[-8,4],[-13,8],[-17,14]],
    [[114,-22],[122,-18],[130,-12],[137,-12],[136,-15],[142,-11],[146,-19],[153,-26],[151,-34],[146,-39],[140,-38],[135,-34],[129,-31],[115,-34]],
    [[44,-25],[47,-25],[50,-15],[49,-12],[44,-17]],
    [[-5,50],[1,51],[2,53],[-2,56],[-2,58],[-5,59],[-6,56],[-3,54],[-5,52]],
    [[-10,52],[-6,52],[-6,55],[-9,54]],
    [[130,31],[132,34],[135,34],[140,36],[142,40],[141,42],[145,44],[141,45],[140,41],[136,37],[131,35]],
    [[95,5],[98,4],[104,-2],[106,-6],[102,-5],[96,0]],
    [[109,2],[114,5],[118,6],[118,1],[116,-4],[111,-3]],
    [[105,-6],[114,-7],[114,-8.5],[106,-7]],
    [[131,-1],[141,-3],[150,-10],[143,-9],[138,-8],[132,-4]],
    [[120,18],[122,18],[124,12],[126,7],[122,7],[120,14]],
    [[172,-34],[178,-38],[175,-41],[172,-41]],
    [[172,-41],[174,-42],[170,-46],[167,-46]],
    [[80,9.5],[82,7],[80,6],[79.8,8]],
    [[-24,65],[-18,66.5],[-14,65],[-19,63.5]],
    [[-85,22],[-80,23],[-74,20],[-78,20]],
    [[12.5,38],[15.5,38],[15,37],[12.5,37.7]],
    [[8.3,41],[9.7,41],[9.5,39],[8.4,39]],
    [[23.5,35.4],[26.2,35.3],[24,35]],
    [[32.3,35],[34.5,35.6],[33,34.6]],
    [[-180,-70],[-120,-74],[-60,-64],[0,-70],[60,-67],[120,-66],[180,-70],[180,-90],[-180,-90]]
  ];
  const texCache = {};
  let realTexOK = false;

  function fallbackTexture() {
    if (texCache[theme]) return texCache[theme];
    const W = 2048, H = 1024;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const light = theme === 'light';
    g.fillStyle = light ? '#bfdcf3' : '#0b1030';
    g.fillRect(0, 0, W, H);
    g.strokeStyle = light ? 'rgba(255,255,255,0.45)' : 'rgba(150,160,255,0.12)';
    g.lineWidth = 1;
    for (let lon = -180; lon <= 180; lon += 30) { const x = (lon + 180) / 360 * W; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (let lat = -60; lat <= 60; lat += 30) { const y = (90 - lat) / 180 * H; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    g.fillStyle = light ? '#f6edd9' : '#2a3566';
    g.strokeStyle = light ? '#d5c3a1' : '#4a5aa0';
    g.lineWidth = 2;
    LAND.forEach((poly) => {
      g.beginPath();
      poly.forEach(([lon, lat], i) => {
        const x = (lon + 180) / 360 * W;
        const y = (90 - lat) / 180 * H;
        if (i) g.lineTo(x, y); else g.moveTo(x, y);
      });
      g.closePath();
      g.fill();
      g.stroke();
    });
    texCache[theme] = c.toDataURL('image/jpeg', 0.9);
    return texCache[theme];
  }

  const texUrl = () => (realTexOK ? (theme === 'light' ? IMG_DAY : IMG_NIGHT) : fallbackTexture());

  function probeRealTexture() {
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => { realTexOK = true; if (globe) { styleGlobe(); globe.bumpImageUrl(IMG_BUMP); } };
    im.src = IMG_DAY;
  }

  function styleGlobe() {
    globe
      .globeImageUrl(texUrl())
      .atmosphereColor(theme === 'light' ? '#f29bbd' : '#b979d4')
      .polygonCapColor(capColor)
      .polygonSideColor(sideColor)
      .polygonStrokeColor(strokeColor);
  }

  function tooltip(html, border) {
    const dark = theme === 'dark';
    return `<div style="padding:7px 11px;background:${dark ? '#17192b' : '#fff'};color:${dark ? '#fff' : '#2b2236'};`
      + `border:1px solid ${border};border-radius:10px;font:13px 'DM Sans',sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.2)">${html}</div>`;
  }

  function initGlobe() {
    if (typeof Globe === 'undefined') {
      const hint = $('globeHint');
      hint.textContent = 'Не удалось загрузить 3D-глобус. Проверьте интернет и обновите страницу.';
      hint.classList.remove('hidden');
      return;
    }

    globe = Globe()(viz)
      .backgroundColor('rgba(0,0,0,0)')
      .showAtmosphere(true)
      .atmosphereAltitude(0.18)
      // страны
      .polygonAltitude(polyAlt)
      .polygonLabel((d) => tooltip(escapeHTML(featureName(d)), 'rgba(160,120,200,.4)'))
      .onPolygonHover((d) => {
        hoverPoly = d;
        viz.style.cursor = d ? 'pointer' : '';
        globe.polygonCapColor(capColor).polygonAltitude(polyAlt);
      })
      .onPolygonClick((d) => {
        stopRotate();
        openCountry(featureName(d));
      })
      // точки, где есть воспоминания
      .pointLat((d) => d.lat)
      .pointLng((d) => d.lng)
      .pointAltitude(0.03)
      .pointRadius(0.55)
      .pointColor((d) => (photosOf(d.country, d.city).length ? '#ff4d86' : '#b9a6cf'))
      .pointLabel((d) => tooltip(`<strong>${escapeHTML(d.city)}</strong>, ${escapeHTML(d.country)}<br>`
        + `<span style="opacity:.7">${photosOf(d.country, d.city).length} фото</span>`, 'rgba(255,77,134,.5)'))
      .onPointClick((d) => {
        stopRotate();
        globe.pointOfView({ lat: d.lat, lng: d.lng, altitude: 1.6 }, 900);
        openCountry(d.country);
        openCity(d.city);
      })
      // пульсирующие кольца вокруг мест с фото
      .ringLat((d) => d.lat)
      .ringLng((d) => d.lng)
      .ringColor(() => (t) => `rgba(255, 77, 134, ${1 - t})`)
      .ringMaxRadius(3.2)
      .ringPropagationSpeed(1.6)
      .ringRepeatPeriod(1800);

    styleGlobe();
    probeRealTexture();

    const controls = globe.controls();
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.5;

    const resize = () => globe.width(viz.clientWidth).height(viz.clientHeight);
    resize();
    if (window.ResizeObserver) new ResizeObserver(resize).observe(viz);
    window.addEventListener('resize', resize);

    globe.pointOfView({ lat: 40, lng: 30, altitude: 2.2 }, 0);

    loadCountryShapes();
  }

  function stopRotate() { if (globe) globe.controls().autoRotate = false; }
  viz.addEventListener('pointerdown', stopRotate);

  async function loadCountryShapes() {
    for (const url of GEOJSON_URLS) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const json = await res.json();
        const feats = json.features.filter((f) => (f.properties || {}).ISO_A2 !== 'AQ');
        feats.forEach((f) => {
          const code = featureCode(f);
          if (code && !countryCenters[code]) countryCenters[code] = bboxCenter(f.geometry);
        });
        globe.polygonsData(feats);
        refreshGlobe();
        return;
      } catch (e) { /* пробуем следующий источник */ }
    }
  }

  function refreshGlobe() {
    visitedCodes.clear();
    places.forEach((p) => {
      const code = countryCode(p.country);
      if (code && photosOf(p.country, p.city).length) visitedCodes.add(code);
    });

    const withPhotos = places.filter((p) => photosOf(p.country, p.city).length);
    $('placesCount').textContent = (mode === 'cloud' ? '☁ Общий альбом · ' : '')
      + (places.length ? `мест: ${places.length} · фото: ${photos.length}` : 'пока нет ни одной точки');

    const chips = $('countryChips');
    chips.innerHTML = '';
    [...new Set(places.map((p) => p.country))].sort((x, y) => x.localeCompare(y, 'ru')).forEach((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = c;
      b.onclick = () => {
        const p = places.find((x) => norm(x.country) === norm(c));
        stopRotate();
        if (globe && p) globe.pointOfView({ lat: p.lat, lng: p.lng, altitude: 1.8 }, 900);
        openCountry(c);
      };
      chips.appendChild(b);
    });

    const hint = $('globeHint');
    if (typeof Globe !== 'undefined') {
      if (places.length) hint.classList.add('hidden');
      else {
        hint.textContent = '';
        hint.classList.add('hidden');
      }
    }

    if (!globe) return;
    globe.pointsData(places.slice());
    globe.ringsData(withPhotos);
    globe.polygonCapColor(capColor);
    globe.pointColor((d) => (photosOf(d.country, d.city).length ? '#ff4d86' : '#b9a6cf'));
  }

  /* ================= Панели страны и города ================= */
  const countryPanel = $('countryPanel');
  const cityPanel = $('cityPanel');

  function openCountry(country) {
    activeCountry = country;
    activeCity = null;
    cityPanel.classList.add('hidden');
    countryPanel.classList.remove('hidden');
    $('countryTitle').textContent = country;
    renderCities();
    countryPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function renderCities() {
    const list = $('cityList');
    list.innerHTML = '';
    const cities = places.filter((p) => norm(p.country) === norm(activeCountry));
    if (!cities.length) {
      list.innerHTML = '<p class="empty">Здесь мы ещё не отмечали места. Добавьте первое фото!</p>';
      return;
    }
    cities.forEach((p) => {
      const n = photosOf(p.country, p.city).length;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'city-card';
      btn.innerHTML = `<strong>${escapeHTML(p.city)}</strong><small>${n} ${pluralize(n, ['фото', 'фото', 'фото'])} · открыть альбом →</small>`;
      btn.onclick = () => {
        stopRotate();
        if (globe) globe.pointOfView({ lat: p.lat, lng: p.lng, altitude: 1.5 }, 800);
        openCity(p.city);
      };
      list.appendChild(btn);
    });
  }

  function openCity(city) {
    activeCity = city;
    const p = findPlace(activeCountry, city);
    $('cityTitle').textContent = `${p ? p.city : city} · ${activeCountry}`;
    cityPanel.classList.remove('hidden');
    renderPhotos();
    cityPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function renderPhotos() {
    const grid = $('photoGrid');
    grid.innerHTML = '';
    const list = photosOf(activeCountry, activeCity);
    if (!list.length) {
      grid.innerHTML = '<p class="empty">Альбом пока пуст. Добавьте сюда ваши совместные кадры!</p>';
      return;
    }
    list.forEach((ph, i) => {
      const card = document.createElement('div');
      card.className = 'photo';
      const img = document.createElement('img');
      img.src = ph.url;
      img.alt = 'Фото из ' + activeCity;
      img.loading = 'lazy';
      img.onclick = () => openLightbox(list, i);
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'remove';
      rm.title = 'Удалить фото';
      rm.textContent = '×';
      rm.onclick = async (e) => {
        e.stopPropagation();
        if (!confirm('Удалить это фото?')) return;
        try { await removePhoto(ph); } catch (err) { alert('Не удалось удалить фото.'); return; }
        renderPhotos();
        renderCities();
        refreshGlobe();
      };
      card.append(img, rm);
      grid.appendChild(card);
    });
  }

  $('closeCountry').onclick = () => { countryPanel.classList.add('hidden'); cityPanel.classList.add('hidden'); };
  $('closeCity').onclick = () => cityPanel.classList.add('hidden');

  $('deletePlaceBtn').onclick = async () => {
    const list = photosOf(activeCountry, activeCity);
    if (!confirm(`Удалить место «${activeCity}»${list.length ? ' вместе с ' + list.length + ' фото' : ''}?`)) return;
    try { await removePlace(activeCountry, activeCity); } catch (err) { alert('Не удалось удалить место.'); return; }
    cityPanel.classList.add('hidden');
    renderCities();
    refreshGlobe();
  };

  /* ================= Просмотр фото ================= */
  const lightbox = $('lightbox');
  function openLightbox(list, i) {
    lightboxList = list;
    lightboxIndex = i;
    showLightbox();
    lightbox.classList.remove('hidden');
  }
  function showLightbox() {
    $('lightboxImg').src = lightboxList[lightboxIndex].url;
    const multi = lightboxList.length > 1;
    $('prevPhoto').classList.toggle('hidden', !multi);
    $('nextPhoto').classList.toggle('hidden', !multi);
  }
  const stepLightbox = (d) => {
    lightboxIndex = (lightboxIndex + d + lightboxList.length) % lightboxList.length;
    showLightbox();
  };
  $('prevPhoto').onclick = (e) => { e.stopPropagation(); stepLightbox(-1); };
  $('nextPhoto').onclick = (e) => { e.stopPropagation(); stepLightbox(1); };
  $('closeLightbox').onclick = () => lightbox.classList.add('hidden');
  lightbox.onclick = (e) => { if (e.target === lightbox) lightbox.classList.add('hidden'); };

  /* ================= Окно добавления ================= */
  const modal = $('addModal');
  const form = $('addForm');
  let pendingApprox = null;
  const status = (t) => { $('formStatus').textContent = t || ''; };

  // список стран для подсказок
  $('countryOptions').innerHTML = countries.map((c) => `<option value="${escapeHTML(c.name)}">`).join('');

  function fillCityOptions() {
    const c = canonicalCountry($('inputCountry').value);
    $('cityOptions').innerHTML = places
      .filter((p) => norm(p.country) === norm(c))
      .map((p) => `<option value="${escapeHTML(p.city)}">`).join('');
  }
  $('inputCountry').addEventListener('input', fillCityOptions);

  function openModal(country, city) {
    form.reset();
    status('');
    pendingApprox = null;
    $('coordsLabel').classList.add('hidden');
    $('inputCountry').value = country || '';
    $('inputCity').value = city || '';
    fillCityOptions();
    modal.classList.remove('hidden');
    (country ? $('inputCity') : $('inputCountry')).focus();
  }
  const closeModal = () => modal.classList.add('hidden');

  $('newPlaceBtn').onclick = () => openModal('', '');
  $('addToCountryBtn').onclick = () => openModal(activeCountry, '');
  $('addToCityBtn').onclick = () => openModal(activeCountry, activeCity);
  $('closeModal').onclick = closeModal;
  modal.addEventListener('mousedown', (e) => { if (e.target === modal) closeModal(); });

  form.onsubmit = async (e) => {
    e.preventDefault();
    const countryRaw = $('inputCountry').value.trim();
    const cityRaw = $('inputCity').value.trim();
    const files = [...$('inputFiles').files].filter((f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
    if (!countryRaw || !cityRaw) return;

    const btn = $('submitBtn');
    btn.disabled = true;
    if (files.length && mode === 'cloud' && !canUpload) {
      status('Чтобы загружать фото в общий альбом, нужен доступ редактора. Попросите владельца страницы выдать его в меню «Поделиться».');
      btn.disabled = false;
      return;
    }

    const country = canonicalCountry(countryRaw);
    let place = findPlace(country, cityRaw);

    if (!place) {
      status('Ищем место на карте…');
      let coords = parseCoords($('inputCoords').value);
      if (!coords) coords = await geocode(cityRaw, country);
      if (!coords) {
        $('coordsLabel').classList.remove('hidden');
        status('Не нашли такой город автоматически. Введите координаты вручную (их можно скопировать из Google Карт: долгое нажатие на точку) или нажмите кнопку ещё раз, чтобы поставить точку примерно в центре страны.');
        if (pendingApprox === norm(country + '|' + cityRaw)) {
          const cc = COUNTRY_CENTER[countryCode(country)];
          if (cc) coords = { lat: cc[0], lng: cc[1] };
        }
        pendingApprox = norm(country + '|' + cityRaw);
        if (!coords) { btn.disabled = false; return; }
      }
      pendingApprox = null;
      place = { city: cityRaw, country, lat: coords.lat, lng: coords.lng };
      try {
        await addPlaceRecord(place);
      } catch (err) {
        status('Не удалось сохранить место: ' + (err && err.message ? err.message : 'ошибка базы данных'));
        btn.disabled = false;
        return;
      }
    }

    let failed = 0;
    let notSaved = 0;
    for (let i = 0; i < files.length; i++) {
      status(`Сохраняем фото ${i + 1} из ${files.length}…`);
      try {
        const blob = await compress(files[i]);
        const ok = await addPhotoRecord(place, blob);
        if (!ok) notSaved++;
      } catch (err) {
        failed++;
      }
    }

    btn.disabled = false;
    closeModal();
    refreshGlobe();
    stopRotate();
    if (globe) globe.pointOfView({ lat: place.lat, lng: place.lng, altitude: 1.6 }, 1000);
    openCountry(place.country);
    openCity(place.city);

    if (failed) alert(`Не удалось обработать файлов: ${failed}. Возможно, формат не поддерживается (например, HEIC в некоторых браузерах).`);
    if (notSaved) alert('Браузер не позволил сохранить фото на диск — они видны сейчас, но пропадут после перезагрузки. Попробуйте открыть сайт через Chrome или Firefox.');
  };

  /* ================= Клавиатура ================= */
  document.addEventListener('keydown', (e) => {
    if (!lightbox.classList.contains('hidden')) {
      if (e.key === 'Escape') lightbox.classList.add('hidden');
      if (e.key === 'ArrowLeft') stepLightbox(-1);
      if (e.key === 'ArrowRight') stepLightbox(1);
    } else if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
      closeModal();
    }
  });

  /* ================= Счётчик отношений ================= */
  const startDateInput = $('startDate');
  function updateCounter() {
    const saved = lsGet(LS_DATE);
    if (!saved) return;
    startDateInput.value = saved;
    const start = new Date(saved + 'T00:00:00');
    const now = new Date();
    if (isNaN(start.getTime()) || start > now) {
      $('counterCaption').textContent = 'Эта дата ещё впереди — всё самое лучшее только начинается!';
      return;
    }
    let years = now.getFullYear() - start.getFullYear();
    let months = now.getMonth() - start.getMonth();
    let days = now.getDate() - start.getDate();
    if (days < 0) { months--; days += new Date(now.getFullYear(), now.getMonth(), 0).getDate(); }
    if (months < 0) { years--; months += 12; }
    const total = Math.floor((now - start) / 86400000);
    $('years').textContent = years;
    $('months').textContent = months;
    $('days').textContent = days;
    $('yearsLabel').textContent = pluralize(years, ['год', 'года', 'лет']);
    $('monthsLabel').textContent = pluralize(months, ['месяц', 'месяца', 'месяцев']);
    $('daysLabel').textContent = pluralize(days, ['день', 'дня', 'дней']);
    $('counterCaption').textContent =
      `Всего ${total} ${pluralize(total, ['счастливый день', 'счастливых дня', 'счастливых дней'])} вместе — и каждый как маленькая история.`;
  }
  $('saveDate').onclick = () => {
    if (!startDateInput.value) return;
    lsSet(LS_DATE, startDateInput.value);
    updateCounter();
  };

  /* ================= Запуск ================= */
  applyTheme(theme);
  updateCounter();
  initGlobe();
  refreshGlobe();

  /* ================= Вход ================= */
  const gate = $('authGate');
  async function startApp() {
    gate.classList.add('hidden');
    $('logoutBtn').classList.remove('hidden');
    await loadAll();
    subscribeRealtime();
  }

  $('authForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('authBtn');
    btn.disabled = true;
    $('authError').textContent = '';
    const { error } = await sb.auth.signInWithPassword({
      email: $('authEmail').value.trim(),
      password: $('authPassword').value
    });
    btn.disabled = false;
    if (error) { $('authError').textContent = 'Неверная почта или пароль.'; return; }
    await startApp();
  };

  $('logoutBtn').onclick = async () => {
    await sb.auth.signOut();
    location.reload();
  };

  (async () => {
    if (!sb) {
      gate.classList.remove('hidden');
      $('authError').textContent = 'Не загрузилась библиотека базы данных. Проверьте интернет и обновите страницу.';
      return;
    }
    const { data } = await sb.auth.getSession();
    if (data.session) await startApp();
    else gate.classList.remove('hidden');
  })();
})();
