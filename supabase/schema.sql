-- =============================================================================
-- MONROE CLOSET STUDIO — SUPABASE SCHEMA (ORDERS, ORDER ITEMS, SHIPMENTS, RLS)
-- Safe to run multiple times (idempotent DDL).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. Optional parcel attributes on existing products table
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'products'
  ) THEN
    ALTER TABLE public.products ADD COLUMN IF NOT EXISTS weight_kg NUMERIC(8, 3);
    ALTER TABLE public.products ADD COLUMN IF NOT EXISTS length_cm NUMERIC(8, 2);
    ALTER TABLE public.products ADD COLUMN IF NOT EXISTS width_cm NUMERIC(8, 2);
    ALTER TABLE public.products ADD COLUMN IF NOT EXISTS height_cm NUMERIC(8, 2);
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Orders table (compatible with existing rental overlap & order_ref queries)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_ref TEXT UNIQUE NOT NULL,
  order_number TEXT UNIQUE,
  first_name TEXT,
  last_name TEXT,
  customer_name TEXT,
  email TEXT,
  phone TEXT,
  social_handle TEXT,
  fulfillment_method TEXT CHECK (fulfillment_method IN ('delivery', 'pickup')),
  delivery_method TEXT,
  shipping_address JSONB,
  city TEXT,
  province TEXT,
  postal_code TEXT,
  branch_or_address TEXT,
  canada_post_office_id TEXT,
  canada_post_office_name TEXT,
  shipping_service_code TEXT,
  shipping_service_name TEXT,
  estimated_delivery TEXT,
  subtotal_amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
  shipping_fee NUMERIC(10, 2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
  tax_label TEXT,
  total_amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'CAD',
  payment_method TEXT NOT NULL DEFAULT 'stripe',
  payment_status TEXT NOT NULL DEFAULT 'pending',
  order_status TEXT NOT NULL DEFAULT 'pending',
  status TEXT NOT NULL DEFAULT 'pending_payment',
  stripe_payment_intent_id TEXT UNIQUE,
  stripe_session_id TEXT,
  tracking_number TEXT,
  tracking_url TEXT,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  "isRental" BOOLEAN NOT NULL DEFAULT FALSE,
  type TEXT NOT NULL DEFAULT 'purchase',
  rental_details JSONB,
  notes TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure columns exist if `orders` was created previously with a minimal schema
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS order_number TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS first_name TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS last_name TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS fulfillment_method TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS shipping_address JSONB;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS postal_code TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS shipping_service_code TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS shipping_service_name TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS estimated_delivery TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS order_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS stripe_session_id TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS canada_post_office_id TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS canada_post_office_name TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS tracking_number TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS tracking_url TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_order_number_unique
  ON public.orders (order_number) WHERE order_number IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_pi_unique
  ON public.orders (stripe_payment_intent_id) WHERE stripe_payment_intent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_email ON public.orders (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_orders_type_status ON public.orders (type, status);
CREATE INDEX IF NOT EXISTS idx_orders_fulfillment_status ON public.orders (fulfillment_method, order_status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON public.orders (created_at DESC);

-- -----------------------------------------------------------------------------
-- 3. Normalized Order Items table
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  product_brand TEXT,
  product_name TEXT NOT NULL,
  product_image TEXT,
  selected_size TEXT,
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
  line_total NUMERIC(10, 2) NOT NULL CHECK (line_total >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON public.order_items (order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_product_id ON public.order_items (product_id);

-- -----------------------------------------------------------------------------
-- 4. Shipments table (created only on admin dispatch via Canada Post API)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shipments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  shipping_provider TEXT NOT NULL DEFAULT 'Canada Post',
  shipping_service TEXT NOT NULL,
  service_code TEXT NOT NULL,
  canada_post_shipment_id TEXT,
  tracking_number TEXT UNIQUE,
  tracking_url TEXT,
  label_url TEXT,
  shipment_status TEXT NOT NULL DEFAULT 'pending_dispatch',
  shipping_cost NUMERIC(10, 2) NOT NULL DEFAULT 0,
  estimated_delivery TEXT,
  tracking_events JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_response JSONB,
  dispatched_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shipments_order_id ON public.shipments (order_id);
CREATE INDEX IF NOT EXISTS idx_shipments_tracking_number ON public.shipments (tracking_number);

-- -----------------------------------------------------------------------------
-- 5. Stripe Webhook Idempotency Log
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stripe_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payment_intent_id TEXT,
  order_ref TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 6. Row Level Security (RLS)
-- Customers cannot read/modify orders, items, or shipments directly via anon key.
-- All checkout/order/admin mutations run on the Express server via Service Role.
-- -----------------------------------------------------------------------------
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_webhook_events ENABLE ROW LEVEL SECURITY;
