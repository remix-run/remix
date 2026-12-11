create table if not exists collections (
  id integer primary key,
  name text not null,
  slug text not null unique
);

create table if not exists categories (
  slug text primary key,
  name text not null,
  collection_id integer not null,
  image_url text,
  product_count integer not null default 0
);

create index if not exists categories_collection_idx on categories (collection_id);

create table if not exists subcollections (
  id integer primary key,
  name text not null,
  category_slug text not null
);

create index if not exists subcollections_category_idx on subcollections (category_slug);

create table if not exists subcategories (
  slug text primary key,
  name text not null,
  subcollection_id integer not null,
  image_url text,
  product_count integer not null default 0
);

create index if not exists subcategories_subcollection_idx on subcategories (subcollection_id);

create table if not exists products (
  slug text primary key,
  name text not null,
  description text not null,
  price real not null,
  subcategory_slug text not null,
  category_slug text,
  image_url text
);

create index if not exists products_subcategory_idx on products (subcategory_slug);
create index if not exists products_category_idx on products (category_slug);
create index if not exists products_name_nocase_idx on products (name collate nocase);

create table if not exists image_sources (
  key text primary key,
  url text not null
);

create index if not exists image_sources_url_idx on image_sources (url);

create table if not exists meta (
  key text primary key,
  value text not null
);

create table if not exists users (
  id integer primary key autoincrement,
  username text not null unique,
  password_hash text not null,
  created_at integer not null
);

create table if not exists cart_items (
  id integer primary key autoincrement,
  owner_key text not null,
  product_slug text not null,
  category_slug text not null,
  subcategory_slug text not null,
  name text not null,
  description text not null,
  price_cents integer not null,
  image_key text not null,
  quantity integer not null,
  updated_at integer not null,
  unique (owner_key, product_slug)
);

create index if not exists cart_items_owner_idx on cart_items (owner_key);

create table if not exists orders (
  id integer primary key autoincrement,
  user_id integer not null,
  po_number text not null,
  total_cents integer not null,
  item_count integer not null,
  status text not null,
  created_at integer not null,
  constraint orders_user_id_fk foreign key (user_id) references users (id) on delete cascade
);

create index if not exists orders_user_id_idx on orders (user_id);

create table if not exists order_items (
  id integer primary key autoincrement,
  order_id integer not null,
  product_slug text not null,
  category_slug text not null,
  subcategory_slug text not null,
  name text not null,
  image_key text not null default '',
  price_cents integer not null,
  quantity integer not null,
  constraint order_items_order_id_fk foreign key (order_id) references orders (id) on delete cascade
);

create index if not exists order_items_order_id_idx on order_items (order_id);

create table if not exists wishlist_lists (
  id integer primary key autoincrement,
  user_id integer not null,
  name text not null,
  is_default integer not null default 0,
  position integer not null,
  created_at integer not null,
  constraint wishlist_lists_user_id_fk foreign key (user_id) references users (id) on delete cascade
);

create index if not exists wishlist_lists_user_id_idx on wishlist_lists (user_id);

create table if not exists wishlist_items (
  id integer primary key autoincrement,
  user_id integer not null,
  list_id integer not null,
  product_slug text not null,
  category_slug text not null,
  subcategory_slug text not null,
  name text not null,
  price_cents integer not null,
  image_key text not null,
  position integer not null,
  created_at integer not null,
  unique (user_id, product_slug),
  constraint wishlist_items_user_id_fk foreign key (user_id) references users (id) on delete cascade,
  constraint wishlist_items_list_id_fk foreign key (list_id) references wishlist_lists (id) on delete cascade
);

create index if not exists wishlist_items_list_id_idx on wishlist_items (list_id);

create table if not exists analytics_counters (
  key text primary key,
  value integer not null
);
