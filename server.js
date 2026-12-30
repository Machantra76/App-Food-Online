import express from "express";
import pg from "pg";
import path from "path";
import { fileURLToPath } from "url";

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

if (!process.env.DATABASE_URL) {
  throw new Error("Missing DATABASE_URL");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

// បង្កើត Table និងទិន្នន័យគំរូស្វ័យប្រវត្តិលើ Neon ពេល Server ចាប់ផ្តើម
async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      location_label VARCHAR(120) DEFAULT 'Phnom Penh',
      is_pro BOOLEAN DEFAULT TRUE
    );
    CREATE TABLE IF NOT EXISTS restaurants (
      id SERIAL PRIMARY KEY,
      name VARCHAR(140) NOT NULL,
      cuisine VARCHAR(80) NOT NULL,
      rating NUMERIC(2,1) DEFAULT 4.8,
      eta_minutes INT DEFAULT 25,
      delivery_fee NUMERIC(10,2) DEFAULT 0.50,
      promo_tag VARCHAR(120),
      image_url TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS menu_items (
      id SERIAL PRIMARY KEY,
      restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
      name VARCHAR(140) NOT NULL,
      price NUMERIC(10,2) NOT NULL,
      original_price NUMERIC(10,2),
      image_url TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cart_items (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL,
      menu_item_id INT REFERENCES menu_items(id) ON DELETE CASCADE,
      quantity INT NOT NULL DEFAULT 1,
      UNIQUE(user_id, menu_item_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL,
      total_amount NUMERIC(10,2) NOT NULL,
      delivery_address TEXT NOT NULL,
      status VARCHAR(30) DEFAULT 'CONFIRMED',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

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
    await pool.query(
      `INSERT INTO menu_items (restaurant_id, name, price, original_price, image_url) VALUES
        ($1, 'Double Blue Cheese Burger', 5.50, 6.90, 'https://images.unsplash.com/photo-1550547660-d9450f859349?w=600'),
        ($1, 'Crispy Golden Fries', 2.20, 2.80, 'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=600'),
        ($2, 'Spicy Tonkotsu Ramen', 6.20, 7.50, 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?w=600'),
        ($3, 'Margherita Woodfire Pizza', 8.90, 10.50, 'https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=600')`,
      [r.rows[0].id, r.rows[1].id, r.rows[2].id]
    );
  }
}
// បញ្ចូលមុខម្ហូបថ្មីទៅ Neon
app.post("/api/menu", async (req, res) => {
  const { restaurantId, name, price, originalPrice, imageUrl } = req.body;
  if (!restaurantId || !name || price == null) {
    return res.status(400).json({ error: "Missing required fields" });
  }
  const { rows } = await pool.query(
    `INSERT INTO menu_items (restaurant_id, name, price, original_price, image_url)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [
      Number(restaurantId),
      name.trim(),
      Number(price),
      originalPrice ? Number(originalPrice) : null,
      (imageUrl || "").trim() || "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=600",
    ]
  );
  res.status(201).json({ item: rows[0] });
});
// បញ្ចូលមុខទំនិញថ្មី
app.post("/api/menu", async (req, res) => {
  const { restaurantId, name, price, originalPrice, imageUrl } = req.body;
  if (!restaurantId || !name || price == null) {
    return res.status(400).json({ error: "Missing fields" });
  }
  const { rows } = await pool.query(
    `INSERT INTO menu_items (restaurant_id, name, price, original_price, image_url)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [
      Number(restaurantId),
      name.trim(),
      Number(price),
      originalPrice ? Number(originalPrice) : null,
      (imageUrl || "").trim() || "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=600",
    ]
  );
  res.status(201).json({ item: rows[0] });
});

// បញ្ចូលហាងថ្មី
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

// លុបមុខទំនិញ
app.delete("/api/menu/:id", async (req, res) => {
  await pool.query("DELETE FROM menu_items WHERE id = $1", [req.params.id]);
  res.json({ ok: true });
});
// បញ្ចូលហាងថ្មីទៅ Neon
app.post("/api/restaurants", async (req, res) => {
  const { name, cuisine, rating = 4.8, etaMinutes = 25, deliveryFee = 0.5, promoTag = "", imageUrl } = req.body;
  if (!name || !cuisine) {
    return res.status(400).json({ error: "Missing name or cuisine" });
  }
  const { rows } = await pool.query(
    `INSERT INTO restaurants (name, cuisine, rating, eta_minutes, delivery_fee, promo_tag, image_url)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [
      name.trim(),
      cuisine.trim(),
      Number(rating),
      Number(etaMinutes),
      Number(deliveryFee),
      promoTag.trim() || null,
      (imageUrl || "").trim() || "https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=900",
    ]
  );
  res.status(201).json({ restaurant: rows[0] });
});

// API Endpoints (Cloud DB - គ្មាន localStorage)
app.get("/api/home", async (req, res) => {
  const q = (req.query.q || "").trim();
  const [restaurants, menu] = await Promise.all([
    q
      ? pool.query("SELECT * FROM restaurants WHERE name ILIKE $1 OR cuisine ILIKE $1 ORDER BY id", [`%${q}%`])
      : pool.query("SELECT * FROM restaurants ORDER BY id"),
    q
      ? pool.query("SELECT * FROM menu_items WHERE name ILIKE $1 ORDER BY id", [`%${q}%`])
      : pool.query("SELECT * FROM menu_items ORDER BY id"),
  ]);
  res.json({ restaurants: restaurants.rows, menu: menu.rows });
});

app.get("/api/cart/:userId", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.menu_item_id, c.quantity, m.name, m.price, m.image_url
     FROM cart_items c JOIN menu_items m ON m.id = c.menu_item_id
     WHERE c.user_id = $1 ORDER BY c.id`,
    [req.params.userId]
  );
  res.json({ items: rows });
});

app.post("/api/cart", async (req, res) => {
  const { userId = 1, menuItemId, delta = 1 } = req.body;
  await pool.query(
    `INSERT INTO cart_items (user_id, menu_item_id, quantity)
     VALUES ($1, $2, GREATEST($3, 1))
     ON CONFLICT (user_id, menu_item_id)
     DO UPDATE SET quantity = cart_items.quantity + $3`,
    [userId, menuItemId, delta]
  );
  await pool.query("DELETE FROM cart_items WHERE quantity <= 0");
  res.json({ ok: true });
});

app.post("/api/orders", async (req, res) => {
  const { userId = 1, deliveryAddress = "Phnom Penh" } = req.body;
  const cart = await pool.query(
    `SELECT c.quantity, m.price FROM cart_items c JOIN menu_items m ON m.id = c.menu_item_id WHERE c.user_id = $1`,
    [userId]
  );
  if (!cart.rows.length) return res.status(400).json({ error: "Cart empty" });
  const total = cart.rows.reduce((s, r) => s + Number(r.price) * r.quantity, 0);
  const order = await pool.query(
    "INSERT INTO orders (user_id, total_amount, delivery_address) VALUES ($1, $2, $3) RETURNING *",
    [userId, total.toFixed(2), deliveryAddress]
  );
  await pool.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
  res.json({ order: order.rows[0] });
});

app.get("/api/orders/:userId", async (req, res) => {
  const { rows } = await pool.query(
    "SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC",
    [req.params.userId]
  );
  res.json({ orders: rows });
});

const PORT = process.env.PORT || 3000;
initDB().then(() => {
  app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
});
