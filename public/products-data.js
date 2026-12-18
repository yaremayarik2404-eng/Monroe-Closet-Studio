const SUPABASE_URL = "https://ngftaomykqwfwyzrtlwj.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_9oJ3_8ZEiX76-l_LQvvtxQ_A7lp-PxF";

const supabaseClient =
  window.supabase && SUPABASE_URL.startsWith("https://")
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
    : null;

window.supabaseClient = supabaseClient;

function mapDbProduct(row) {
  return {
    id: row.id,
    brand: row.brand,
    title: row.title,
    category: row.category,
    subcategory: row.subcategory,
    price: row.price,
    compareAtPrice: Number(row.compare_at_price ?? row.compareAtPrice) || 0,
    originalPrice: row.original_price ?? row.originalPrice ?? 0,
    sku: row.sku || "",
    isActive: row.is_active !== false,
    condition: row.condition,
    rentalAvailable: Boolean(row.rental_available ?? row.rentalAvailable),
    rentalPrice: row.rental_price ?? row.rentalPrice ?? null,
    rentalDeposit: row.rental_deposit ?? row.rentalDeposit ?? 250,
    minRentalDays: row.min_rental_days ?? row.minRentalDays ?? 3,
    rentalOnly: Boolean(row.rental_available ?? row.rentalAvailable) && (!row.price || Number(row.price) <= 0),
    images: Array.isArray(row.images)
      ? row.images
      : (typeof row.images === "string" && row.images.trim().startsWith("[")
          ? JSON.parse(row.images)
          : (row.images ? [row.images] : [])),
    description: row.description || "",
    details: row.details || {},
    stock: row.stock !== undefined && row.stock !== null ? Math.max(0, Number(row.stock)) : 1,
    isSold: Boolean(row.is_sold) || (row.stock !== undefined && row.stock !== null && Number(row.stock) <= 0),
    isonmainpage: Boolean(row.isonmainpage ?? row.rentalAvailable)
  };
}

window.getProductById = function(id) {
  if (id === null || id === undefined) return null;
  const targetId = String(id);
  return getProductItems().find(p => String(p.id) === targetId) || null;
};

function getProductItems() {
  if (Array.isArray(window.__LIVE_PRODUCTS__)) {
    return window.__LIVE_PRODUCTS__.filter(p => p && p.isActive !== false);
  }

  if (typeof MONROE_PRODUCTS !== "undefined" && MONROE_PRODUCTS) {
    if (Array.isArray(MONROE_PRODUCTS)) {
      if (MONROE_PRODUCTS.length > 0 && Array.isArray(MONROE_PRODUCTS[0]?.items)) {
        return MONROE_PRODUCTS[0].items;
      }
      return MONROE_PRODUCTS;
    }
    if (Array.isArray(MONROE_PRODUCTS.items)) {
      return MONROE_PRODUCTS.items;
    }
  }

  return [];
}

async function fetchProductsFromSupabase() {
  if (!supabaseClient) return getProductItems();

  const { data, error } = await supabaseClient
    .from("products")
    .select("*")
    .order("id", { ascending: true });

  if (error) {
    console.error("Supabase error:", error);
    return getProductItems();
  }

  if (!Array.isArray(data) || data.length === 0) {
    console.warn("Supabase returned empty products table");
    return getProductItems();
  }

  window.__LIVE_PRODUCTS__ = data.map(mapDbProduct).filter(p => p.isActive !== false);
  return window.__LIVE_PRODUCTS__;
}

// =============================================================================
// SUPABASE CART API (per-browser session_id stored in cookie)
// =============================================================================
const CART_SESSION_COOKIE = "monroe_cart_session_id";
let memoryCartSessionId = null;

function getCartSessionId() {
  if (memoryCartSessionId) return memoryCartSessionId;

  const cookies = document.cookie ? document.cookie.split(";") : [];
  for (const cookie of cookies) {
    const [rawName, ...rest] = cookie.trim().split("=");
    if (rawName === CART_SESSION_COOKIE) {
      const value = decodeURIComponent(rest.join("=") || "").trim();
      if (value) {
        memoryCartSessionId = value;
        return value;
      }
    }
  }

  const generated =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `mcs-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  memoryCartSessionId = generated;
  try {
    document.cookie = `${CART_SESSION_COOKIE}=${encodeURIComponent(generated)}; path=/; max-age=31536000; SameSite=Lax`;
  } catch (_) {}

  return generated;
}

function mapDbCartRow(row) {
  return {
    id: row.product_id,
    cartRowId: row.id,
    brand: row.brand || "",
    title: row.title || "Archival piece",
    price: Number(row.price) || 0,
    image: row.image || "",
    quantity: Math.max(1, Number(row.quantity) || 1)
  };
}

window.fetchCartFromSupabase = async function() {
  if (!supabaseClient) return [];

  const sessionId = getCartSessionId();
  const { data, error } = await supabaseClient
    .from("cart")
    .select("*")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Supabase cart fetch error:", error);
    return [];
  }

  return Array.isArray(data) ? data.map(mapDbCartRow) : [];
};

window.addCartItemToSupabase = async function(product, qty = 1) {
  if (!supabaseClient || !product) return null;

  const sessionId = getCartSessionId();
  const productId = String(product.id);
  const addQty = Math.max(1, Number(qty) || 1);

  const { data: existing, error: selectError } = await supabaseClient
    .from("cart")
    .select("id, quantity")
    .eq("session_id", sessionId)
    .eq("product_id", productId)
    .maybeSingle();

  if (selectError) {
    console.error("Supabase cart lookup error:", selectError);
    return null;
  }

  if (existing) {
    const nextQty = (Number(existing.quantity) || 0) + addQty;
    const { data, error } = await supabaseClient
      .from("cart")
      .update({ quantity: nextQty })
      .eq("id", existing.id)
      .select()
      .single();

    if (error) {
      console.error("Supabase cart update error:", error);
      return null;
    }
    return mapDbCartRow(data);
  }

  const image =
    (Array.isArray(product.images) && product.images[0]) ||
    product.image ||
    "";

  const { data, error } = await supabaseClient
    .from("cart")
    .insert([
      {
        session_id: sessionId,
        product_id: productId,
        brand: product.brand || "",
        title: product.title || "Archival piece",
        price: Number(product.price) || 0,
        image,
        quantity: addQty
      }
    ])
    .select()
    .single();

  if (error) {
    console.error("Supabase cart insert error:", error);
    return null;
  }

  return mapDbCartRow(data);
};

window.updateCartItemQtyInSupabase = async function(productId, delta) {
  if (!supabaseClient) return false;

  const sessionId = getCartSessionId();
  const targetId = String(productId);

  const { data: existing, error: selectError } = await supabaseClient
    .from("cart")
    .select("id, quantity")
    .eq("session_id", sessionId)
    .eq("product_id", targetId)
    .maybeSingle();

  if (selectError) {
    console.error("Supabase cart qty lookup error:", selectError);
    return false;
  }
  if (!existing) return false;

  const nextQty = (Number(existing.quantity) || 1) + Number(delta || 0);
  if (nextQty <= 0) {
    const { error } = await supabaseClient
      .from("cart")
      .delete()
      .eq("id", existing.id);

    if (error) {
      console.error("Supabase cart delete error:", error);
      return false;
    }
    return true;
  }

  const { error } = await supabaseClient
    .from("cart")
    .update({ quantity: nextQty })
    .eq("id", existing.id);

  if (error) {
    console.error("Supabase cart qty update error:", error);
    return false;
  }
  return true;
};

window.removeCartItemFromSupabase = async function(productId) {
  if (!supabaseClient) return false;

  const sessionId = getCartSessionId();
  const { error } = await supabaseClient
    .from("cart")
    .delete()
    .eq("session_id", sessionId)
    .eq("product_id", String(productId));

  if (error) {
    console.error("Supabase cart remove error:", error);
    return false;
  }
  return true;
};

window.clearCartInSupabase = async function() {
  if (!supabaseClient) return false;

  const sessionId = getCartSessionId();
  const { error } = await supabaseClient
    .from("cart")
    .delete()
    .eq("session_id", sessionId);

  if (error) {
    console.error("Supabase cart clear error:", error);
    return false;
  }
  return true;
};