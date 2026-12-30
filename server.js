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

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      location_label VARCHAR(120) DEFAULT 'Phnom Penh',
      is_pro BOOLEAN DEFAULT TRUE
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
      eta_minutes INT DEFAULT 25,
      delivery_fee NUMERIC(10,2) DEFAULT 0.50,
      promo_tag VARCHAR(120),
      promo_expires_at TIMESTAMPTZ,
      image_url TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS menu_items (
      id SERIAL PRIMARY KEY,
      restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
      category_id INT REFERENCES categories(id) ON DELETE SET NULL,
      name VARCHAR(140) NOT NULL,
      price NUMERIC(10,2) NOT NULL,
      original_price NUMERIC(10,2),
      prep_minutes INT DEFAULT 15,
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
      estimated_minutes INT DEFAULT 25,
      accepted_at TIMESTAMPTZ,
      delivered_at TIMESTAMPTZ,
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
    ALTER TABLE menu_items
      ADD COLUMN IF NOT EXISTS category_id INT REFERENCES categories(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS prep_minutes INT DEFAULT 15;
    ALTER TABLE restaurants
      ADD COLUMN IF NOT EXISTS promo_expires_at TIMESTAMPTZ;
    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS estimated_minutes INT DEFAULT 25,
      ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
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
      INSERT INTO restaurants (name, cuisine, rating, eta_minutes, delivery_fee, promo_tag, promo_expires_at, image_url)
      VALUES
        ('BlueBite Burger House', 'Burgers', 4.9, 20, 0.50, 'Free Delivery', NOW() + INTERVAL '2 hours', 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=900'),
        ('Tokyo Soup & Noodles', 'Asian', 4.8, 25, 0.70, '20% OFF', NOW() + INTERVAL '4 hours', 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?w=900'),
        ('Napoli Blue Pizza', 'Pizza', 4.7, 30, 0.80, 'Combo Deal', NULL, 'https://images.unsplash.com/photo-1513104890138-7c749659a591?w=900')
      RETURNING id
    `);
    const cats = await pool.query("SELECT id, name FROM categories ORDER BY id");
    const burgerCat = cats.rows.find((c) => c.name === "Burgers")?.id || null;
    const asianCat = cats.rows.find((c) => c.name === "Asian")?.id || null;
    const pizzaCat = cats.rows.find((c) => c.name === "Pizza")?.id || null;

    await pool.query(
      `INSERT INTO menu_items (restaurant_id, category_id, name, price, original_price, prep_minutes, image_url) VALUES
        ($1, $4, 'Double Blue Cheese Burger', 5.50, 6.90, 12, 'https://images.unsplash.com/photo-1550547660-d9450f859349?w=600'),
        ($1, $4, 'Crispy Golden Fries', 2.20, 2.80, 8, 'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=600'),
        ($2, $5, 'Spicy Tonkotsu Ramen', 6.20, 7.50, 15, 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?w=600'),
        ($3, $6, 'Margherita Woodfire Pizza', 8.90, 10.50, 18, 'https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=600')`,
      [r.rows[0].id, r.rows[1].id, r.rows[2].id, burgerCat, asianCat, pizzaCat]
    );
  }
}

app.get("/api/home", async (req, res) => {
  const q = (req.query.q || "").trim();
  const [categories, restaurants, menu] = await Promise.all([
    pool.query("SELECT * FROM categories ORDER BY id DESC"),
    q
      ? pool.query("SELECT * FROM restaurants WHERE name ILIKE $1 OR cuisine ILIKE $1 ORDER BY id DESC", [`%${q}%`])
      : pool.query("SELECT * FROM restaurants ORDER BY id DESC"),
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
  res.json({
    categories: categories.rows,
    restaurants: restaurants.rows,
    menu: menu.rows,
  });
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
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid category id" });
  await pool.query("DELETE FROM categories WHERE id = $1", [id]);
  res.json({ ok: true });
});

// Menu CRUD
app.post("/api/menu", async (req, res) => {
  const {
    restaurantId,
    categoryId,
    categoryName,
    categoryImageUrl,
    name,
    price,
    originalPrice,
    prepMinutes = 15,
    imageUrl,
  } = req.body;

  if (!restaurantId || !name || price == null) {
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

    const prep = Math.max(1, Number(prepMinutes) || 15);
    const { rows } = await client.query(
      `INSERT INTO menu_items (restaurant_id, category_id, name, price, original_price, prep_minutes, image_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        Number(restaurantId),
        finalCategoryId,
        name.trim(),
        Number(price),
        originalPrice ? Number(originalPrice) : null,
        prep,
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

app.delete("/api/menu/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid menu id" });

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

// Restaurants CRUD (promoExpiresAt ISO timestamp ពិតប្រាកដ)
app.post("/api/restaurants", async (req, res) => {
  const { name, cuisine, promoTag = "", promoExpiresAt = null, etaMinutes = 25, imageUrl } = req.body;
  if (!name || !cuisine) {
    return res.status(400).json({ error: "Missing name or cuisine" });
  }
  const eta = Math.max(5, Number(etaMinutes) || 25);
  let expiresIso = null;
  if (promoExpiresAt) {
    const parsed = new Date(promoExpiresAt);
    if (!Number.isNaN(parsed.getTime())) {
      expiresIso = parsed.toISOString();
    }
  }
  const { rows } = await pool.query(
    `INSERT INTO restaurants (name, cuisine, rating, eta_minutes, delivery_fee, promo_tag, promo_expires_at, image_url)
     VALUES ($1, $2, 4.8, $3, 0.50, $4, $5, $6) RETURNING *`,
    [
      name.trim(),
      cuisine.trim(),
      eta,
      promoTag.trim() || null,
      expiresIso,
      (imageUrl || "").trim() || "https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=900",
    ]
  );
  res.status(201).json({ restaurant: rows[0] });
});

app.delete("/api/restaurants/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid restaurant id" });
  const result = await pool.query("DELETE FROM restaurants WHERE id = $1 RETURNING id", [id]);
  if (!result.rowCount) return res.status(404).json({ error: "Restaurant not found" });
  res.json({ ok: true, deletedId: result.rows[0].id });
});

// Cart
app.get("/api/cart/:userId", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.menu_item_id, c.quantity, m.name, m.price, m.prep_minutes, m.image_url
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

// Orders
app.post("/api/orders", async (req, res) => {
  const { userId = 1, deliveryAddress = "Phnom Penh" } = req.body;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const cart = await client.query(
      `SELECT c.menu_item_id, c.quantity, m.name, m.price, m.prep_minutes
       FROM cart_items c JOIN menu_items m ON m.id = c.menu_item_id
       WHERE c.user_id = $1`,
      [userId]
    );
    if (!cart.rows.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Cart empty" });
    }
    const total = cart.rows.reduce((s, r) => s + Number(r.price) * r.quantity, 0);
    const maxPrep = Math.max(...cart.rows.map((r) => Number(r.prep_minutes) || 15));
    const estimatedMinutes = maxPrep + 10;

    const orderRes = await client.query(
      "INSERT INTO orders (user_id, total_amount, delivery_address, estimated_minutes) VALUES ($1, $2, $3, $4) RETURNING *",
      [userId, total.toFixed(2), deliveryAddress, estimatedMinutes]
    );
    const order = orderRes.rows[0];

    for (const item of cart.rows) {
      await client.query(
        `INSERT INTO order_items (order_id, menu_item_id, item_name, price, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [order.id, item.menu_item_id, item.name, item.price, item.quantity]
      );
    }

    await client.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    await client.query("COMMIT");

    if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
      const text =
        `🔔 Order ថ្មី #${order.id}\n` +
        `📍 អាសយដ្ឋាន: ${order.delivery_address}\n` +
        `⏱️ ប៉ាន់ស្មាន: ${order.estimated_minutes} នាទី\n` +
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
      COALESCE(
        json_agg(
          json_build_object('name', oi.item_name, 'price', oi.price, 'quantity', oi.quantity)
        ) FILTER (WHERE oi.id IS NOT NULL),
        '[]'
      ) AS items
    FROM orders o
    LEFT JOIN order_items oi ON oi.order_id = o.id
    GROUP BY o.id
    ORDER BY o.created_at DESC
    LIMIT 50
  `);
  res.json({ orders: rows });
});

app.get("/api/orders/:userId", async (req, res) => {
  const { rows } = await pool.query(
    "SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC",
    [req.params.userId]
  );
  res.json({ orders: rows });
});

app.patch("/api/orders/:id/status", async (req, res) => {
  const id = Number(req.params.id);
  const { status, estimatedMinutes } = req.body;
  const allowed = ["CONFIRMED", "PREPARING", "DELIVERED", "CANCELLED"];
  if (!Number.isInteger(id) || !allowed.includes(status)) {
    return res.status(400).json({ error: "Invalid request" });
  }
  const eta = estimatedMinutes ? Math.max(1, Number(estimatedMinutes)) : null;
  const { rows } = await pool.query(
    `UPDATE orders
     SET status = $1,
         estimated_minutes = COALESCE($2, estimated_minutes),
         accepted_at = CASE
           WHEN $1 = 'PREPARING' AND accepted_at IS NULL THEN NOW()
           ELSE accepted_at
         END,
         delivered_at = CASE
           WHEN $1 = 'DELIVERED' THEN NOW()
           ELSE delivered_at
         END
     WHERE id = $3 RETURNING *`,
    [status, eta, id]
  );
  res.json({ order: rows[0] });
});

const PORT = process.env.PORT || 3000;
initDB().then(() => {
  app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
});
