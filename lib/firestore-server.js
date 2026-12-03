// lib/firestore-server.js
// קריאת מוצרים וקטגוריות בזמן רינדור בשרת (SSR / build), דרך ה REST API של
// Firestore. הכל ציבורי לקריאה, ולכן אין צורך במפתח שרת.
//
// כל עמוד מוצר נקרא עם getServerSideProps, ולכן בלי מטמון כל צפייה הייתה
// מורידה את כל הקטלוג שוב ושוב. המטמון הזה מחזיק את התוצאה לחמש דקות
// ומאחד בקשות מקבילות לקריאה אחת.

const PROJECT_ID = 'find4u-il-aefd0';
const API_KEY =
  process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
  'AIzaSyCwpXCeGMYK10KvU8JJ5uES5DJSG0Sq6jU';

const CACHE_TTL_MS = 5 * 60 * 1000;

const cache = new Map();
const inflight = new Map();

const PAGE_SIZE = 300;

// Firestore מחזיר page אחד בכל בקשה (עד 300 מסמכים כאן). בלי מעקב אחרי
// nextPageToken כל מוצר שמעבר לעמוד הראשון פשוט לא קיים בצד השרת, ועמוד
// המוצר שלו מחזיר 404 למרות שהוא מופיע ברשימה.
function baseUrl(collectionName, pageToken) {
  return (
    `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}` +
    `/databases/(default)/documents/${collectionName}` +
    `?pageSize=${PAGE_SIZE}&key=${API_KEY}` +
    (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '')
  );
}

// ממיר ערך Firestore REST לערך JavaScript רגיל.
function parseValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) {
    const list = (value.arrayValue && value.arrayValue.values) || [];
    return list.map(parseValue);
  }
  if ('mapValue' in value) {
    const fields = (value.mapValue && value.mapValue.fields) || {};
    return parseFields(fields);
  }
  return null;
}

function parseFields(fields) {
  const result = {};
  Object.entries(fields || {}).forEach(([key, value]) => {
    result[key] = parseValue(value);
  });
  return result;
}

async function readCollection(collectionName) {
  const rows = [];
  let pageToken = null;

  try {
    do {
      const response = await fetch(baseUrl(collectionName, pageToken), {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return rows;

      const json = await response.json();
      (json.documents || []).forEach((document) => {
        rows.push({
          id: document.name.split('/').pop(),
          ...parseFields(document.fields),
        });
      });
      pageToken = json.nextPageToken || null;
    } while (pageToken);

    return rows;
  } catch {
    return rows;
  }
}

function fetchCollection(collectionName) {
  const hit = cache.get(collectionName);
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.data);

  const running = inflight.get(collectionName);
  if (running) return running;

  const task = readCollection(collectionName)
    .then((data) => {
      // תוצאה ריקה לא נשמרת, כדי שתקלת רשת רגעית לא תיתקע לחמש דקות.
      if (data.length) {
        cache.set(collectionName, { data, expires: Date.now() + CACHE_TTL_MS });
      }
      return data;
    })
    .finally(() => {
      inflight.delete(collectionName);
    });

  inflight.set(collectionName, task);
  return task;
}

// ניקוי יזום של המטמון (למשל אחרי עדכון מוצר מהאדמין).
export function clearServerCache() {
  cache.clear();
}

export function fetchProductsServer() {
  return fetchCollection('products');
}

export function fetchCategoriesServer() {
  return fetchCollection('categories');
}

// ---------------------------------------------------------------------
// מוצר אחד בלבד — לעמוד המוצר ולמעבר מ-/go.
// ---------------------------------------------------------------------

function documentUrl(collectionName, id) {
  return (
    `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}` +
    `/databases/(default)/documents/${collectionName}/${encodeURIComponent(id)}` +
    `?key=${API_KEY}`
  );
}

function queryUrl() {
  return (
    `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}` +
    `/databases/(default)/documents:runQuery?key=${API_KEY}`
  );
}

async function readDocument(collectionName, id) {
  try {
    const response = await fetch(documentUrl(collectionName, id), {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;

    const json = await response.json();
    if (!json || !json.name) return null;
    return { id: json.name.split('/').pop(), ...parseFields(json.fields) };
  } catch {
    return null;
  }
}

async function readBySlug(collectionName, slug) {
  try {
    const response = await fetch(queryUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: collectionName }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'slug' },
              op: 'EQUAL',
              value: { stringValue: slug },
            },
          },
          limit: 1,
        },
      }),
    });
    if (!response.ok) return null;

    // runQuery מחזיר מערך, ולפעמים איבר בלי document כשאין תוצאה.
    const rows = await response.json();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row && row.document && row.document.name) {
        return {
          id: row.document.name.split('/').pop(),
          ...parseFields(row.document.fields),
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * מוצר אחד לפי מה שכתוב בכתובת (slug או מזהה).
 *
 * למה זה קיים: עמוד מוצר קרא את כל הקטלוג (עד 300 מסמכים) בכל צפייה,
 * כדי להציג מוצר אחד — וזה מה שרוקן את מכסת הקריאות היומית של Spark.
 * כאן קוראים מסמך אחד. רק קישור ותיק без slug נפל לקריאת הקטלוג.
 */
export async function fetchProductServer(param) {
  const key = decodeURIComponent(String(param || ''));
  if (!key) return null;

  const cacheKey = `product:${key}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.data);

  const running = inflight.get(cacheKey);
  if (running) return running;

  const task = (async () => {
    const byId = await readDocument('products', key);
    if (byId) return byId;

    const bySlug = await readBySlug('products', key);
    if (bySlug) return bySlug;

    // גיבוי למוצרים ותיקים: ה-slug נגזר מהשם, ולכן אין שדה לחיפוש.
    const all = await fetchProductsServer();
    return (
      all.find((item) => item.slug === key) ||
      all.find((item) => item.id === key) ||
      null
    );
  })()
    .then((product) => {
      if (product) {
        cache.set(cacheKey, { data: product, expires: Date.now() + CACHE_TTL_MS });
      }
      return product;
    })
    .finally(() => {
      inflight.delete(cacheKey);
    });

  inflight.set(cacheKey, task);
  return task;
}
