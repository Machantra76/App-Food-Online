import express from "express";
import pg from "pg";
import path from "path";
import { fileURLToPath } from "url";

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

// អនុញ្ញាត JSON ទំហំដល់ 10MB សម្រាប់ទទួលរូបភាពពី Choose File
app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "public")));

if (!process.env.DATABASE_URL) {
  throw new Error("Missing DATABASE_URL environment variable");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

function resolveDeviceKey(req, explicitDeviceId = null) {
  const raw =
    explicitDeviceId ??
    req.body?.deviceId ??
    req.query?.deviceId ??
    req.headers["x-device-id"] ??
    "";
  const cleaned = String(raw || "").trim().replace(/[^a-zA-Z0-9._:-]/g, "").slice(0, 120);
  return cleaned || null;
}

function computeRestaurantRating({ rating, likes_count, ratings_count, reviews_count }) {
  const likes = Math.max(0, Number(likes_count) || 0);
  const ratingsCount = Math.max(0, Number(ratings_count) || 0);
  const reviewsCount = Math.max(0, Number(reviews_count) || 0);
  const totalVotes = likes + ratingsCount + reviewsCount;

  const baseRating = Number(rating);
  const hasBase = Number.isFinite(baseRating) && baseRating > 0;

  if (totalVotes <= 0) {
    return hasBase ? Number(baseRating.toFixed(1)) : 4.8;
  }

  const seed = hasBase ? baseRating : 4.8;
  const priorWeight = 5;
  const likeScore = 5.0;
  const computed = ((seed * priorWeight) + (likeScore * likes)) / (priorWeight + likes);
  return Number(Math.min(5, Math.max(1, computed)).toFixed(1));
}

// បង្កើត Table និងទិន្នន័យគំរូស្វ័យប្រវត្តិលើ Neon ពេល Server ចាប់ផ្តើម
async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      device_key VARCHAR(120),
      name VARCHAR(120) NOT NULL,
      phone VARCHAR(40),
      address TEXT,
      gps_lat DOUBLE PRECISION,
      gps_lng DOUBLE PRECISION,
      gps_accuracy DOUBLE PRECISION,
      location_label VARCHAR(120) DEFAULT 'Phnom Penh',
      is_pro BOOLEAN DEFAULT TRUE,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS categories (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      image_url TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS restaurants (
      id SERIAL PRIMARY KEY,
      name VARCHAR(140) NOT NULL,
      cuisine VARCHAR(80) NOT NULL,
      rating NUMERIC(2,1) DEFAULT 4.8,
      likes_count INT NOT NULL DEFAULT 0,
      ratings_count INT NOT NULL DEFAULT 0,
      reviews_count INT NOT NULL DEFAULT 0,
      eta_minutes INT DEFAULT 25,
      delivery_fee NUMERIC(10,2) DEFAULT 0.50,
      promo_tag VARCHAR(120),
      image_url TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS restaurant_likes (
      restaurant_id INT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      user_id INT NOT NULL,
      device_key VARCHAR(120) NOT NULL DEFAULT 'default',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (restaurant_id, device_key)
    );
    CREATE TABLE IF NOT EXISTS menu_items (
      id SERIAL PRIMARY KEY,
      restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
      category_id INT REFERENCES categories(id) ON DELETE SET NULL,
      name VARCHAR(140) NOT NULL,
      price NUMERIC(10,2) NOT NULL,
      original_price NUMERIC(10,2),
      discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
      image_url TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cart_items (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL,
      device_key VARCHAR(120) NOT NULL DEFAULT 'default',
      menu_item_id INT REFERENCES menu_items(id) ON DELETE CASCADE,
      quantity INT NOT NULL DEFAULT 1,
      UNIQUE(device_key, menu_item_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL,
      device_key VARCHAR(120),
      total_amount NUMERIC(10,2) NOT NULL,
      delivery_address TEXT NOT NULL,
      customer_name VARCHAR(120),
      customer_phone VARCHAR(40),
      customer_address TEXT,
      gps_lat DOUBLE PRECISION,
      gps_lng DOUBLE PRECISION,
      gps_accuracy DOUBLE PRECISION,
      status VARCHAR(30) DEFAULT 'CONFIRMED',
      eta_minutes INT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id SERIAL PRIMARY KEY,
      order_id INT REFERENCES orders(id) ON DELETE CASCADE,
      menu_item_id INT REFERENCES menu_items(id) ON DELETE SET NULL,
      item_name VARCHAR(140) NOT NULL,
      price NUMERIC(10,2) NOT NULL,
      quantity INT NOT NULL
    );
  `);

  await pool.query(`
    ALTER TABLE restaurants
    ADD COLUMN IF NOT EXISTS likes_count INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS ratings_count INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS reviews_count INT NOT NULL DEFAULT 0
  `);

  await pool.query(`
    ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS category_id INT REFERENCES categories(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS eta_minutes INT,
    ADD COLUMN IF NOT EXISTS device_key VARCHAR(120)
  `);

  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS device_key VARCHAR(120),
    ADD COLUMN IF NOT EXISTS phone VARCHAR(40),
    ADD COLUMN IF NOT EXISTS address TEXT,
    ADD COLUMN IF NOT EXISTS gps_lat DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS gps_lng DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS gps_accuracy DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS customer_name VARCHAR(120),
    ADD COLUMN IF NOT EXISTS customer_phone VARCHAR(40),
    ADD COLUMN IF NOT EXISTS customer_address TEXT,
    ADD COLUMN IF NOT EXISTS gps_lat DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS gps_lng DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS gps_accuracy DOUBLE PRECISION
  `);

  await pool.query(`
    ALTER TABLE cart_items
    ADD COLUMN IF NOT EXISTS device_key VARCHAR(120) NOT NULL DEFAULT 'default'
  `);
  await pool.query(`
    UPDATE cart_items
    SET device_key = 'user:' || user_id::text
    WHERE device_key IS NULL OR device_key = '' OR device_key = 'default'
  `);
  await pool.query(`
    ALTER TABLE cart_items
    DROP CONSTRAINT IF EXISTS cart_items_user_id_menu_item_id_key
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS cart_items_device_menu_uidx
    ON cart_items (device_key, menu_item_id)
  `);

  await pool.query(`
    ALTER TABLE restaurant_likes
    ADD COLUMN IF NOT EXISTS device_key VARCHAR(120) NOT NULL DEFAULT 'default'
  `);
  await pool.query(`
    UPDATE restaurant_likes
    SET device_key = 'user:' || user_id::text
    WHERE device_key IS NULL OR device_key = '' OR device_key = 'default'
  `);
  await pool.query(`
    ALTER TABLE restaurant_likes
    DROP CONSTRAINT IF EXISTS restaurant_likes_pkey
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS restaurant_likes_device_uidx
    ON restaurant_likes (restaurant_id, device_key)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS users_device_key_idx ON users (device_key)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS orders_device_key_idx ON orders (device_key)
  `);

  const catCount = await pool.query("SELECT COUNT(*) FROM categories");
  if (Number(catCount.rows[0].count) === 0) {
    await pool.query(`
      INSERT INTO categories (name, image_url) VALUES
        ('Burgers', 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=400'),
        ('Asian', 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?w=400'),
        ('Pizza', 'https://images.unsplash.com/photo-1513104890138-7c749659a591?w=400')
    `);
  }

  const count = await pool.query("SELECT COUNT(*) FROM restaurants");
  if (Number(count.rows[0].count) === 0) {
    await pool.query(
      "INSERT INTO users (id, name, location_label, is_pro) VALUES (1, 'Guest Buyer', 'Phnom Penh', true) ON CONFLICT DO NOTHING"
    );
    const r = await pool.query(`
      INSERT INTO restaurants (name, cuisine, rating, eta_minutes, delivery_fee, promo_tag, image_url)
      VALUES
        ('BlueBite Burger House', 'Burgers', 4.9, 20, 0.50, 'Free Delivery', 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=900'),
        ('Tokyo Soup & Noodles', 'Asian', 4.8, 25, 0.70, '20% OFF', 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?w=900'),
        ('Napoli Blue Pizza', 'Pizza', 4.7, 30, 0.80, 'Combo Deal', 'https://images.unsplash.com/photo-1513104890138-7c749659a591?w=900')
      RETURNING id
    `);
    const cats = await pool.query("SELECT id, name FROM categories ORDER BY id");
    const burgerCat = cats.rows.find((c) => c.name === "Burgers")?.id || null;
    const asianCat = cats.rows.find((c) => c.name === "Asian")?.id || null;
    const pizzaCat = cats.rows.find((c) => c.name === "Pizza")?.id || null;

    await pool.query(
      `INSERT INTO menu_items (restaurant_id, category_id, name, price, original_price, discount_percent, image_url) VALUES
        ($1, $4, 'Double Blue Cheese Burger', 5.50, 6.90, 20.29, 'https://images.unsplash.com/photo-1550547660-d9450f859349?w=600'),
        ($1, $4, 'Crispy Golden Fries', 2.20, 2.80, 21.43, 'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=600'),
        ($2, $5, 'Spicy Tonkotsu Ramen', 6.20, 7.50, 17.33, 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?w=600'),
        ($3, $6, 'Margherita Woodfire Pizza', 8.90, 10.50, 15.24, 'https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=600')`,
      [r.rows[0].id, r.rows[1].id, r.rows[2].id, burgerCat, asianCat, pizzaCat]
    );
  }
}

// Sign Up / រក្សាទុក Profile ភ្ញៀវ + GPS (បំបែកតាម device_key មិន overwrite អ្នកផ្សេង)
app.post("/api/users/signup", async (req, res) => {
  const { userId, name, phone, address, gps } = req.body || {};
  const deviceKey = resolveDeviceKey(req);
  const cleanName = String(name || "").trim();
  const cleanPhone = String(phone || "").trim();
  const cleanAddress = String(address || "").trim();

  if (!cleanName || !cleanPhone || !cleanAddress) {
    return res.status(400).json({ error: "Missing name, phone, or address" });
  }

  const lat = gps && gps.lat !== undefined && gps.lat !== null ? Number(gps.lat) : null;
  const lng = gps && gps.lng !== undefined && gps.lng !== null ? Number(gps.lng) : null;
  const accuracy =
    gps && gps.accuracy !== undefined && gps.accuracy !== null ? Number(gps.accuracy) : null;

  const validLat = Number.isFinite(lat) ? lat : null;
  const validLng = Number.isFinite(lng) ? lng : null;
  const validAccuracy = Number.isFinite(accuracy) ? accuracy : null;

  try {
    let row;
    const requestedId = Number(userId);

    if (deviceKey) {
      const existingByDevice = await pool.query(
        "SELECT id FROM users WHERE device_key = $1 ORDER BY id DESC LIMIT 1",
        [deviceKey]
      );
      if (existingByDevice.rows.length) {
        const updated = await pool.query(
          `UPDATE users
           SET name = $1,
               phone = $2,
               address = $3,
               location_label = $3,
               gps_lat = $4,
               gps_lng = $5,
               gps_accuracy = $6,
               updated_at = NOW()
           WHERE id = $7
           RETURNING *`,
          [cleanName, cleanPhone, cleanAddress, validLat, validLng, validAccuracy, existingByDevice.rows[0].id]
        );
        row = updated.rows[0];
      }
    }

    if (!row && Number.isInteger(requestedId) && requestedId > 1) {
      const existing = await pool.query("SELECT id, device_key FROM users WHERE id = $1", [requestedId]);
      if (existing.rows.length && (!existing.rows[0].device_key || existing.rows[0].device_key === deviceKey)) {
        const updated = await pool.query(
          `UPDATE users
           SET device_key = COALESCE($1, device_key),
               name = $2,
               phone = $3,
               address = $4,
               location_label = $4,
               gps_lat = $5,
               gps_lng = $6,
               gps_accuracy = $7,
               updated_at = NOW()
           WHERE id = $8
           RETURNING *`,
          [deviceKey, cleanName, cleanPhone, cleanAddress, validLat, validLng, validAccuracy, requestedId]
        );
        row = updated.rows[0];
      }
    }

    if (!row && !deviceKey) {
      const byPhone = await pool.query(
        `SELECT id FROM users
         WHERE phone = $1 AND id > 1 AND device_key IS NULL
         ORDER BY id DESC LIMIT 1`,
        [cleanPhone]
      );
      if (byPhone.rows.length) {
        const updated = await pool.query(
          `UPDATE users
           SET name = $1,
               phone = $2,
               address = $3,
               location_label = $3,
               gps_lat = $4,
               gps_lng = $5,
               gps_accuracy = $6,
               updated_at = NOW()
           WHERE id = $7
           RETURNING *`,
          [cleanName, cleanPhone, cleanAddress, validLat, validLng, validAccuracy, byPhone.rows[0].id]
        );
        row = updated.rows[0];
      }
    }

    if (!row) {
      const inserted = await pool.query(
        `INSERT INTO users (device_key, name, phone, address, location_label, gps_lat, gps_lng, gps_accuracy, updated_at)
         VALUES ($1, $2, $3, $4, $4, $5, $6, $7, NOW())
         RETURNING *`,
        [deviceKey, cleanName, cleanPhone, cleanAddress, validLat, validLng, validAccuracy]
      );
      row = inserted.rows[0];
    }

    res.status(201).json({ user: row });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Toggle Like / ពេញចិត្តហាងលើ Neon DB ហើយគណនា rating ឡើងវិញ
app.post("/api/restaurants/:id/like", async (req, res) => {
  const restaurantId = Number(req.params.id);
  const userId = Number(req.body?.userId ?? 1);
  if (!Number.isInteger(restaurantId) || restaurantId <= 0) {
    return res.status(400).json({ error: "Invalid restaurant id" });
  }
  const safeUserId = Number.isInteger(userId) && userId > 0 ? userId : 1;
  const deviceKey = resolveDeviceKey(req) || `user:${safeUserId}`;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const restRes = await client.query("SELECT * FROM restaurants WHERE id = $1", [restaurantId]);
    if (!restRes.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Restaurant not found" });
    }

    const existing = await client.query(
      "SELECT 1 FROM restaurant_likes WHERE restaurant_id = $1 AND device_key = $2",
      [restaurantId, deviceKey]
    );

    let liked = false;
    if (existing.rows.length) {
      await client.query(
        "DELETE FROM restaurant_likes WHERE restaurant_id = $1 AND device_key = $2",
        [restaurantId, deviceKey]
      );
      liked = false;
    } else {
      await client.query(
        "INSERT INTO restaurant_likes (restaurant_id, user_id, device_key) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [restaurantId, safeUserId, deviceKey]
      );
      liked = true;
    }

    const countRes = await client.query(
      "SELECT COUNT(*)::int AS cnt FROM restaurant_likes WHERE restaurant_id = $1",
      [restaurantId]
    );
    const likesCount = countRes.rows[0].cnt;
    const currentRest = restRes.rows[0];
    const computedRating = computeRestaurantRating({
      rating: currentRest.rating,
      likes_count: likesCount,
      ratings_count: currentRest.ratings_count,
      reviews_count: currentRest.reviews_count,
    });

    const updatedRes = await client.query(
      `UPDATE restaurants
       SET likes_count = $1,
           rating = $2
       WHERE id = $3
       RETURNING *`,
      [likesCount, computedRating, restaurantId]
    );

    await client.query("COMMIT");
    res.json({
      restaurant: {
        ...updatedRes.rows[0],
        liked_by_me: liked,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ទាញទិន្នន័យ Categories, ហាង និងមុខម្ហូប
app.get("/api/home", async (req, res) => {
  const q = (req.query.q || "").trim();
  const userId = Number(req.query.userId || 1);
  const safeUserId = Number.isInteger(userId) && userId > 0 ? userId : 1;
  const deviceKey = resolveDeviceKey(req) || `user:${safeUserId}`;

  const restQuery = q
    ? pool.query(
        `SELECT r.*,
          COALESCE(lc.likes_total, r.likes_count, 0)::int AS likes_count,
          CASE WHEN ul.device_key IS NOT NULL THEN TRUE ELSE FALSE END AS liked_by_me
         FROM restaurants r
         LEFT JOIN (
           SELECT restaurant_id, COUNT(*)::int AS likes_total
           FROM restaurant_likes
           GROUP BY restaurant_id
         ) lc ON lc.restaurant_id = r.id
         LEFT JOIN restaurant_likes ul
           ON ul.restaurant_id = r.id AND ul.device_key = $2
         WHERE r.name ILIKE $1 OR r.cuisine ILIKE $1
         ORDER BY r.id DESC`,
        [`%${q}%`, deviceKey]
      )
    : pool.query(
        `SELECT r.*,
          COALESCE(lc.likes_total, r.likes_count, 0)::int AS likes_count,
          CASE WHEN ul.device_key IS NOT NULL THEN TRUE ELSE FALSE END AS liked_by_me
         FROM restaurants r
         LEFT JOIN (
           SELECT restaurant_id, COUNT(*)::int AS likes_total
           FROM restaurant_likes
           GROUP BY restaurant_id
         ) lc ON lc.restaurant_id = r.id
         LEFT JOIN restaurant_likes ul
           ON ul.restaurant_id = r.id AND ul.device_key = $1
         ORDER BY r.id DESC`,
        [deviceKey]
      );

  const [categories, restaurants, menu] = await Promise.all([
    pool.query("SELECT * FROM categories ORDER BY id DESC"),
    restQuery,
    q
      ? pool.query(
          `SELECT m.*, c.name AS category_name, c.image_url AS category_image
           FROM menu_items m
           LEFT JOIN categories c ON c.id = m.category_id
           WHERE m.name ILIKE $1 OR c.name ILIKE $1
           ORDER BY m.id DESC`,
          [`%${q}%`]
        )
      : pool.query(
          `SELECT m.*, c.name AS category_name, c.image_url AS category_image
           FROM menu_items m
           LEFT JOIN categories c ON c.id = m.category_id
           ORDER BY m.id DESC`
        ),
  ]);

  const normalizedRestaurants = restaurants.rows.map((r) => ({
    ...r,
    rating: computeRestaurantRating(r),
  }));

  res.json({
    categories: categories.rows,
    restaurants: normalizedRestaurants,
    menu: menu.rows,
  });
});

// Edit Category
app.patch("/api/categories/:id", async (req, res) => {
  const id = Number(req.params.id);
  const { name, imageUrl } = req.body || {};
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid category id" });
  }
  const { rows } = await pool.query(
    `UPDATE categories
     SET name = COALESCE(NULLIF($1, ''), name),
         image_url = COALESCE(NULLIF($2, ''), image_url)
     WHERE id = $3
     RETURNING *`,
    [(name || "").trim(), (imageUrl || "").trim(), id]
  );
  if (!rows.length) return res.status(404).json({ error: "Category not found" });
  res.json({ category: rows[0] });
});

// Edit Restaurant
app.patch("/api/restaurants/:id", async (req, res) => {
  const id = Number(req.params.id);
  const { name, cuisine, promoTag, imageUrl } = req.body || {};
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid restaurant id" });
  }
  const { rows } = await pool.query(
    `UPDATE restaurants
     SET name = COALESCE(NULLIF($1, ''), name),
         cuisine = COALESCE(NULLIF($2, ''), cuisine),
         promo_tag = $3,
         image_url = COALESCE(NULLIF($4, ''), image_url)
     WHERE id = $5
     RETURNING *`,
    [
      (name || "").trim(),
      (cuisine || "").trim(),
      (promoTag || "").trim() || null,
      (imageUrl || "").trim(),
      id,
    ]
  );
  if (!rows.length) return res.status(404).json({ error: "Restaurant not found" });
  res.json({ restaurant: rows[0] });
});

// Edit Menu Item (including original_price & discount_percent)
app.patch("/api/menu/:id", async (req, res) => {
  const id = Number(req.params.id);
  const { restaurantId, categoryId, name, price, originalPrice, discountPercent, imageUrl } = req.body || {};
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid menu id" });
  }

  const rawOrig =
    originalPrice !== undefined && originalPrice !== null && String(originalPrice).trim() !== ""
      ? Number(originalPrice)
      : null;
  const rawPct =
    discountPercent !== undefined && discountPercent !== null && String(discountPercent).trim() !== ""
      ? Number(discountPercent)
      : null;
  const rawPrice =
    price !== undefined && price !== null && String(price).trim() !== "" ? Number(price) : null;

  let finalOriginalPrice = Number.isFinite(rawOrig) && rawOrig > 0 ? rawOrig : null;
  let finalDiscountPercent = Number.isFinite(rawPct) && rawPct >= 0 && rawPct <= 100 ? rawPct : 0;
  let finalPrice = Number.isFinite(rawPrice) && rawPrice >= 0 ? rawPrice : 0;

  if (finalOriginalPrice && Number.isFinite(rawPct) && rawPct > 0 && rawPct <= 100) {
    finalPrice = Number((finalOriginalPrice * (1 - rawPct / 100)).toFixed(2));
    finalDiscountPercent = Number(rawPct.toFixed(2));
  } else if (finalOriginalPrice && finalOriginalPrice > finalPrice && finalPrice > 0) {
    finalDiscountPercent = Number(
      (((finalOriginalPrice - finalPrice) / finalOriginalPrice) * 100).toFixed(2)
    );
  } else {
    finalOriginalPrice = null;
    finalDiscountPercent = 0;
  }

  const { rows } = await pool.query(
    `UPDATE menu_items
     SET restaurant_id = COALESCE($1, restaurant_id),
         category_id = $2,
         name = COALESCE(NULLIF($3, ''), name),
         price = $4,
         original_price = $5,
         discount_percent = $6,
         image_url = COALESCE(NULLIF($7, ''), image_url)
     WHERE id = $8
     RETURNING *`,
    [
      restaurantId ? Number(restaurantId) : null,
      categoryId ? Number(categoryId) : null,
      (name || "").trim(),
      finalPrice,
      finalOriginalPrice,
      finalDiscountPercent,
      (imageUrl || "").trim(),
      id,
    ]
  );
  if (!rows.length) return res.status(404).json({ error: "Menu item not found" });
  res.json({ item: rows[0] });
});

// Categories CRUD
app.post("/api/categories", async (req, res) => {
  const { name, imageUrl } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: "Missing category name" });
  }
  const { rows } = await pool.query(
    `INSERT INTO categories (name, image_url) VALUES ($1, $2) RETURNING *`,
    [
      name.trim(),
      (imageUrl || "").trim() || "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=400",
    ]
  );
  res.status(201).json({ category: rows[0] });
});

app.delete("/api/categories/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid category id" });
  }
  await pool.query("DELETE FROM categories WHERE id = $1", [id]);
  res.json({ ok: true });
});

app.delete("/api/orders/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid order id" });
  }
  const result = await pool.query("DELETE FROM orders WHERE id = $1 RETURNING id", [id]);
  if (!result.rowCount) {
    return res.status(404).json({ error: "Order not found" });
  }
  res.json({ ok: true, deletedId: result.rows[0].id });
});

// បញ្ចូលមុខទំនិញថ្មី (គាំទ្រ original_price + discount_percent + price)
app.post("/api/menu", async (req, res) => {
  const {
    restaurantId,
    categoryId,
    categoryName,
    categoryImageUrl,
    name,
    price,
    originalPrice,
    discountPercent,
    imageUrl,
  } = req.body;

  if (!restaurantId || !name || (price == null && originalPrice == null)) {
    return res.status(400).json({ error: "Missing fields" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let finalCategoryId = categoryId ? Number(categoryId) : null;

    if (categoryName && categoryName.trim()) {
      const existing = await client.query(
        "SELECT id FROM categories WHERE LOWER(name) = LOWER($1) LIMIT 1",
        [categoryName.trim()]
      );
      if (existing.rows.length) {
        finalCategoryId = existing.rows[0].id;
        if (categoryImageUrl && categoryImageUrl.trim()) {
          await client.query("UPDATE categories SET image_url = $1 WHERE id = $2", [
            categoryImageUrl.trim(),
            finalCategoryId,
          ]);
        }
      } else {
        const createdCat = await client.query(
          "INSERT INTO categories (name, image_url) VALUES ($1, $2) RETURNING id",
          [
            categoryName.trim(),
            (categoryImageUrl || "").trim() ||
              "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=400",
          ]
        );
        finalCategoryId = createdCat.rows[0].id;
      }
    }

    const rawOrig =
      originalPrice !== undefined && originalPrice !== null && String(originalPrice).trim() !== ""
        ? Number(originalPrice)
        : null;
    const rawPct =
      discountPercent !== undefined && discountPercent !== null && String(discountPercent).trim() !== ""
        ? Number(discountPercent)
        : null;
    const rawPrice =
      price !== undefined && price !== null && String(price).trim() !== "" ? Number(price) : null;

    let finalOriginalPrice = Number.isFinite(rawOrig) && rawOrig > 0 ? rawOrig : null;
    let finalDiscountPercent =
      Number.isFinite(rawPct) && rawPct >= 0 && rawPct <= 100 ? rawPct : 0;
    let finalPrice = Number.isFinite(rawPrice) && rawPrice >= 0 ? rawPrice : 0;

    if (finalOriginalPrice && Number.isFinite(rawPct) && rawPct > 0 && rawPct <= 100) {
      finalPrice = Number((finalOriginalPrice * (1 - rawPct / 100)).toFixed(2));
      finalDiscountPercent = Number(rawPct.toFixed(2));
    } else if (finalOriginalPrice && finalOriginalPrice > finalPrice && finalPrice > 0) {
      finalDiscountPercent = Number(
        (((finalOriginalPrice - finalPrice) / finalOriginalPrice) * 100).toFixed(2)
      );
    } else {
      finalOriginalPrice = null;
      finalDiscountPercent = 0;
    }

    const { rows } = await client.query(
      `INSERT INTO menu_items (restaurant_id, category_id, name, price, original_price, discount_percent, image_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        Number(restaurantId),
        finalCategoryId,
        name.trim(),
        finalPrice,
        finalOriginalPrice,
        finalDiscountPercent,
        (imageUrl || "").trim() || "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=600",
      ]
    );

    await client.query("COMMIT");
    res.status(201).json({ item: rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// លុបមុខទំនិញ + លុប Category របស់វាផងដែរ (បើគ្មានមុខទំនិញផ្សេងប្រើ)
app.delete("/api/menu/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid menu id" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const target = await client.query(
      "DELETE FROM menu_items WHERE id = $1 RETURNING category_id",
      [id]
    );
    const categoryId = target.rows[0]?.category_id;
    let deletedCategory = false;

    if (categoryId) {
      const remaining = await client.query(
        "SELECT COUNT(*) FROM menu_items WHERE category_id = $1",
        [categoryId]
      );
      if (Number(remaining.rows[0].count) === 0) {
        await client.query("DELETE FROM categories WHERE id = $1", [categoryId]);
        deletedCategory = true;
      }
    }

    await client.query("COMMIT");
    res.json({ ok: true, deletedCategory });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Restaurants CRUD
app.post("/api/restaurants", async (req, res) => {
  const { name, cuisine, promoTag = "", imageUrl } = req.body;
  if (!name || !cuisine) {
    return res.status(400).json({ error: "Missing name or cuisine" });
  }
  const { rows } = await pool.query(
    `INSERT INTO restaurants (name, cuisine, rating, eta_minutes, delivery_fee, promo_tag, image_url)
     VALUES ($1, $2, 4.8, 25, 0.50, $3, $4) RETURNING *`,
    [
      name.trim(),
      cuisine.trim(),
      promoTag.trim() || null,
      (imageUrl || "").trim() || "https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=900",
    ]
  );
  res.status(201).json({ restaurant: rows[0] });
});

app.delete("/api/restaurants/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid restaurant id" });
  }
  const result = await pool.query("DELETE FROM restaurants WHERE id = $1 RETURNING id", [id]);
  if (!result.rowCount) {
    return res.status(404).json({ error: "Restaurant not found" });
  }
  res.json({ ok: true, deletedId: result.rows[0].id });
});

// Cart (ដាច់ដោយឡែកតាម device_key)
app.get("/api/cart/:userId", async (req, res) => {
  const rawUserId = Number(req.params.userId);
  const safeUserId = Number.isInteger(rawUserId) && rawUserId > 0 ? rawUserId : 1;
  const deviceKey = resolveDeviceKey(req) || `user:${safeUserId}`;

  const { rows } = await pool.query(
    `SELECT c.menu_item_id, c.quantity, m.name, m.price, m.original_price, m.discount_percent, m.image_url
     FROM cart_items c JOIN menu_items m ON m.id = c.menu_item_id
     WHERE c.device_key = $1 ORDER BY c.id`,
    [deviceKey]
  );
  res.json({ items: rows });
});

app.post("/api/cart", async (req, res) => {
  const { userId = 1, menuItemId, delta = 1 } = req.body || {};
  const rawUserId = Number(userId);
  const safeUserId = Number.isInteger(rawUserId) && rawUserId > 0 ? rawUserId : 1;
  const deviceKey = resolveDeviceKey(req) || `user:${safeUserId}`;

  await pool.query(
    `INSERT INTO cart_items (user_id, device_key, menu_item_id, quantity)
     VALUES ($1, $2, $3, GREATEST($4, 1))
     ON CONFLICT (device_key, menu_item_id)
     DO UPDATE SET quantity = cart_items.quantity + $4`,
    [safeUserId, deviceKey, menuItemId, delta]
  );
  await pool.query("DELETE FROM cart_items WHERE device_key = $1 AND quantity <= 0", [deviceKey]);
  res.json({ ok: true });
});

// Orders
app.post("/api/orders", async (req, res) => {
  const {
    userId = 1,
    deliveryAddress = "Phnom Penh",
    customerName,
    customerPhone,
    customerAddress,
    gps,
    customer,
  } = req.body || {};

  const rawUserId = Number(userId);
  const safeUserId = Number.isInteger(rawUserId) && rawUserId > 0 ? rawUserId : 1;
  const deviceKey = resolveDeviceKey(req) || `user:${safeUserId}`;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const cart = await client.query(
      `SELECT c.menu_item_id, c.quantity, m.name, m.price
       FROM cart_items c JOIN menu_items m ON m.id = c.menu_item_id
       WHERE c.device_key = $1`,
      [deviceKey]
    );
    if (!cart.rows.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Cart empty" });
    }

    const userRes = await client.query(
      `SELECT id, name, phone, address, gps_lat, gps_lng, gps_accuracy
       FROM users
       WHERE device_key = $1 OR id = $2
       ORDER BY CASE WHEN device_key = $1 THEN 0 ELSE 1 END, id DESC
       LIMIT 1`,
      [deviceKey, safeUserId]
    );
    const savedUser = userRes.rows[0] || {};
    const orderOwnerId = savedUser.id || safeUserId;

    const finalName = (customer?.name || customerName || savedUser.name || "").trim() || null;
    const finalPhone = (customer?.phone || customerPhone || savedUser.phone || "").trim() || null;
    const finalAddress =
      (customer?.address || customerAddress || deliveryAddress || savedUser.address || "Phnom Penh").trim();

    const rawGps = customer?.gps || gps || null;
    const lat = rawGps && rawGps.lat !== undefined && rawGps.lat !== null ? Number(rawGps.lat) : savedUser.gps_lat;
    const lng = rawGps && rawGps.lng !== undefined && rawGps.lng !== null ? Number(rawGps.lng) : savedUser.gps_lng;
    const accuracy =
      rawGps && rawGps.accuracy !== undefined && rawGps.accuracy !== null
        ? Number(rawGps.accuracy)
        : savedUser.gps_accuracy;

    const validLat = Number.isFinite(Number(lat)) ? Number(lat) : null;
    const validLng = Number.isFinite(Number(lng)) ? Number(lng) : null;
    const validAccuracy = Number.isFinite(Number(accuracy)) ? Number(accuracy) : null;

    const total = cart.rows.reduce((s, r) => s + Number(r.price) * r.quantity, 0);
    const orderRes = await client.query(
      `INSERT INTO orders (
         user_id, device_key, total_amount, delivery_address,
         customer_name, customer_phone, customer_address,
         gps_lat, gps_lng, gps_accuracy
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        orderOwnerId,
        deviceKey,
        total.toFixed(2),
        finalAddress,
        finalName,
        finalPhone,
        finalAddress,
        validLat,
        validLng,
        validAccuracy,
      ]
    );
    const order = orderRes.rows[0];

    for (const item of cart.rows) {
      await client.query(
        `INSERT INTO order_items (order_id, menu_item_id, item_name, price, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [order.id, item.menu_item_id, item.name, item.price, item.quantity]
      );
    }

    await client.query("DELETE FROM cart_items WHERE device_key = $1", [deviceKey]);
    await client.query("COMMIT");

    if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
      const gpsLine =
        validLat !== null && validLng !== null
          ? `\n🛰️ GPS: https://maps.google.com/?q=${validLat},${validLng}`
          : "";
      const text =
        `🔔 Order ថ្មី #${order.id}\n` +
        `👤 ឈ្មោះ: ${finalName || "-"}\n` +
        `📞 ទូរស័ព្ទ: ${finalPhone || "-"}\n` +
        `📍 អាសយដ្ឋាន: ${order.delivery_address}${gpsLine}\n` +
        `💵 សរុប: $${Number(order.total_amount).toFixed(2)}`;
      fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text }),
      }).catch(() => {});
    }

    res.json({ order });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.get("/api/orders", async (req, res) => {
  const { rows } = await pool.query(`
    SELECT o.*,
      COALESCE(u.name, o.customer_name) AS resolved_customer_name,
      COALESCE(u.phone, o.customer_phone) AS resolved_customer_phone,
      COALESCE(o.customer_address, o.delivery_address, u.address) AS resolved_customer_address,
      COALESCE(o.gps_lat, u.gps_lat) AS resolved_gps_lat,
      COALESCE(o.gps_lng, u.gps_lng) AS resolved_gps_lng,
      COALESCE(o.gps_accuracy, u.gps_accuracy) AS resolved_gps_accuracy,
      COALESCE(
        json_agg(
          json_build_object('name', oi.item_name, 'price', oi.price, 'quantity', oi.quantity)
        ) FILTER (WHERE oi.id IS NOT NULL),
        '[]'
      ) AS items
    FROM orders o
    LEFT JOIN users u ON u.id = o.user_id
    LEFT JOIN order_items oi ON oi.order_id = o.id
    GROUP BY o.id, u.name, u.phone, u.address, u.gps_lat, u.gps_lng, u.gps_accuracy
    ORDER BY o.created_at DESC
    LIMIT 50
  `);
  res.json({ orders: rows });
});

app.get("/api/orders/:userId", async (req, res) => {
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: "Invalid user id" });
  }
  const deviceKey = resolveDeviceKey(req);

  const queryText = deviceKey
    ? `
      SELECT o.*,
        COALESCE(u.name, o.customer_name) AS resolved_customer_name,
        COALESCE(u.phone, o.customer_phone) AS resolved_customer_phone,
        COALESCE(o.customer_address, o.delivery_address, u.address) AS resolved_customer_address,
        COALESCE(o.gps_lat, u.gps_lat) AS resolved_gps_lat,
        COALESCE(o.gps_lng, u.gps_lng) AS resolved_gps_lng,
        COALESCE(o.gps_accuracy, u.gps_accuracy) AS resolved_gps_accuracy,
        COALESCE(
          json_agg(
            json_build_object('name', oi.item_name, 'price', oi.price, 'quantity', oi.quantity)
            ORDER BY oi.id
          ) FILTER (WHERE oi.id IS NOT NULL),
          '[]'
        ) AS items
      FROM orders o
      LEFT JOIN users u ON u.id = o.user_id
      LEFT JOIN order_items oi ON oi.order_id = o.id
      WHERE o.device_key = $1 OR (o.device_key IS NULL AND o.user_id = $2)
      GROUP BY o.id, u.name, u.phone, u.address, u.gps_lat, u.gps_lng, u.gps_accuracy
      ORDER BY o.created_at DESC
      LIMIT 50
    `
    : `
      SELECT o.*,
        COALESCE(u.name, o.customer_name) AS resolved_customer_name,
        COALESCE(u.phone, o.customer_phone) AS resolved_customer_phone,
        COALESCE(o.customer_address, o.delivery_address, u.address) AS resolved_customer_address,
        COALESCE(o.gps_lat, u.gps_lat) AS resolved_gps_lat,
        COALESCE(o.gps_lng, u.gps_lng) AS resolved_gps_lng,
        COALESCE(o.gps_accuracy, u.gps_accuracy) AS resolved_gps_accuracy,
        COALESCE(
          json_agg(
            json_build_object('name', oi.item_name, 'price', oi.price, 'quantity', oi.quantity)
            ORDER BY oi.id
          ) FILTER (WHERE oi.id IS NOT NULL),
          '[]'
        ) AS items
      FROM orders o
      LEFT JOIN users u ON u.id = o.user_id
      LEFT JOIN order_items oi ON oi.order_id = o.id
      WHERE o.user_id = $1
      GROUP BY o.id, u.name, u.phone, u.address, u.gps_lat, u.gps_lng, u.gps_accuracy
      ORDER BY o.created_at DESC
      LIMIT 50
    `;

  const params = deviceKey ? [deviceKey, userId] : [userId];
  const { rows } = await pool.query(queryText, params);
  res.json({ orders: rows });
});

app.patch("/api/orders/:id/status", async (req, res) => {
  const id = Number(req.params.id);
  const { status, eta_minutes, etaMinutes } = req.body;
  const allowed = ["CONFIRMED", "PREPARING", "DELIVERED", "COMPLETED", "CANCELLED"];
  if (!Number.isInteger(id) || !allowed.includes(status)) {
    return res.status(400).json({ error: "Invalid request" });
  }

  const rawEta = eta_minutes ?? etaMinutes;
  const hasEta = rawEta !== undefined && rawEta !== null && rawEta !== "";
  const parsedEta = hasEta ? Number(rawEta) : null;
  if (hasEta && (!Number.isInteger(parsedEta) || parsedEta < 0 || parsedEta > 240)) {
    return res.status(400).json({ error: "Invalid eta_minutes" });
  }

  const { rows } = await pool.query(
    `UPDATE orders
     SET status = $1,
         eta_minutes = COALESCE($2, eta_minutes)
     WHERE id = $3
     RETURNING *`,
    [status, parsedEta, id]
  );
  if (!rows.length) {
    return res.status(404).json({ error: "Order not found" });
  }
  res.json({ order: rows[0] });
});

const PORT = process.env.PORT || 3000;
initDB().then(() => {
  app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
});
