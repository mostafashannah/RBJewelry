import { db } from "@/lib/db";

const SHOPIFY_DOMAIN = process.env.SHOPIFY_STORE_DOMAIN!;
const API_VERSION = "2025-01";

// Client-credentials token cache (expires ~24h)
let _ccToken: string | null = null;
let _ccExpires = 0;

async function getAccessToken(): Promise<string> {
  const clientId = process.env.SHOPIFY_CLIENT_ID;
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;

  // Use client credentials grant if available (auto-refreshing, no manual token needed)
  if (clientId && clientSecret) {
    if (_ccToken && Date.now() < _ccExpires - 60_000) return _ccToken;
    const shop = SHOPIFY_DOMAIN.replace(".myshopify.com", "");
    const res = await fetch(`https://${shop}.myshopify.com/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }).toString(),
    });
    if (res.ok) {
      const { access_token, expires_in } = await res.json() as { access_token: string; expires_in: number };
      _ccToken = access_token;
      _ccExpires = Date.now() + expires_in * 1000;
      return access_token;
    }
  }

  // Fall back to stored OAuth token or env var
  const config = await db.shopifyConfig.findFirst({ where: { shop: SHOPIFY_DOMAIN } });
  if (config?.accessToken) return config.accessToken;
  const envToken = process.env.SHOPIFY_ADMIN_API_ACCESS_TOKEN;
  if (envToken) return envToken;
  throw new Error("Shopify not connected.");
}

async function shopifyGraphQL<T>(query: string, variables?: Record<string, unknown>, apiVersion: string = API_VERSION): Promise<T> {
  const accessToken = await getAccessToken();
  const url = `https://${SHOPIFY_DOMAIN}/admin/api/${apiVersion}/graphql.json`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "X-Shopify-Access-Token": accessToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    throw new Error(`Shopify Admin API error ${res.status}: ${await res.text()}`);
  }
  const json = await res.json() as { data?: T; errors?: { message: string }[] };
  if (json.errors?.length) {
    throw new Error(`Shopify GraphQL error: ${json.errors.map((e) => e.message).join(", ")}`);
  }
  return json.data as T;
}

const PRODUCTS_QUERY = `
  query getProducts($first: Int!, $after: String) {
    products(first: $first, after: $after) {
      pageInfo { hasNextPage endCursor }
      edges {
        node {
          id
          title
          handle
          status
          descriptionHtml
          tags
          productType
          vendor
          variants(first: 20) {
            edges {
              node {
                id
                title
                price
                compareAtPrice
                sku
                inventoryQuantity
                availableForSale
                inventoryPolicy
                inventoryItem { id tracked }
                image { url altText }
                selectedOptions { name value }
              }
            }
          }
          images(first: 10) {
            edges { node { url altText } }
          }
        }
      }
    }
  }
`;

type GQLVariantNode = {
  id: string; title: string; price: string; compareAtPrice?: string | null;
  sku: string; inventoryQuantity: number; availableForSale?: boolean; inventoryPolicy?: string;
  inventoryItem: { id: string; tracked?: boolean };
  image?: { url: string; altText: string | null } | null;
  selectedOptions?: { name: string; value: string }[];
};

export async function getProducts(limit = 50, afterCursor?: string): Promise<{ products: ShopifyProduct[] }> {
  const data = await shopifyGraphQL<{
    products: {
      pageInfo: { hasNextPage: boolean; endCursor: string };
      edges: { node: {
        id: string; title: string; handle: string; status: string;
        descriptionHtml: string; tags: string[]; productType: string; vendor: string;
        variants: { edges: { node: GQLVariantNode }[] };
        images: { edges: { node: { url: string; altText: string | null } }[] };
      } }[];
    };
  }>(PRODUCTS_QUERY, { first: limit, after: afterCursor ?? null });

  const products: ShopifyProduct[] = data.products.edges.map(({ node }) => ({
    id: parseInt(node.id.replace("gid://shopify/Product/", "")),
    title: node.title,
    handle: node.handle,
    status: node.status.toLowerCase(),
    body_html: node.descriptionHtml,
    tags: node.tags.join(", "),
    product_type: node.productType,
    vendor: node.vendor,
    variants: node.variants.edges.map(({ node: v }) => ({
      id: parseInt(v.id.replace("gid://shopify/ProductVariant/", "")),
      title: v.title,
      price: v.price,
      compare_at_price: v.compareAtPrice ?? null,
      sku: v.sku,
      inventory_quantity: v.inventoryQuantity,
      available_for_sale: v.availableForSale,
      inventory_tracked: v.inventoryItem.tracked,
      inventory_policy: v.inventoryPolicy?.toLowerCase(),
      inventory_item_id: parseInt(v.inventoryItem.id.replace("gid://shopify/InventoryItem/", "")),
      image: v.image ? { src: v.image.url, alt: v.image.altText } : null,
      selectedOptions: v.selectedOptions ?? [],
    })),
    images: node.images.edges.map(({ node: img }) => ({ src: img.url, alt: img.altText })),
  }));

  return { products };
}

const ORDERS_QUERY = `
  query getOrders($first: Int!, $query: String) {
    orders(first: $first, query: $query) {
      edges {
        node {
          id
          name
          email
          phone
          totalPriceSet { shopMoney { amount currencyCode } }
          financialStatus
          fulfillmentStatus
          createdAt
          shippingAddress { firstName lastName phone }
          lineItems(first: 20) {
            edges { node { title quantity originalUnitPriceSet { shopMoney { amount } } } }
          }
        }
      }
    }
  }
`;

export async function getOrders(limit = 50, status = "any"): Promise<{ orders: ShopifyOrder[] }> {
  const query = status !== "any" ? `status:${status}` : undefined;
  const data = await shopifyGraphQL<{
    orders: { edges: { node: {
      id: string; name: string; email: string; phone: string | null;
      totalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
      financialStatus: string; fulfillmentStatus: string | null; createdAt: string;
      shippingAddress: { firstName: string; lastName: string; phone: string } | null;
      lineItems: { edges: { node: { title: string; quantity: number; originalUnitPriceSet: { shopMoney: { amount: string } } } }[] };
    } }[] };
  }>(ORDERS_QUERY, { first: limit, query: query ?? null });

  const orders: ShopifyOrder[] = data.orders.edges.map(({ node }) => ({
    id: parseInt(node.id.replace("gid://shopify/Order/", "")),
    order_number: parseInt(node.name.replace("#", "")),
    email: node.email,
    phone: node.phone,
    total_price: node.totalPriceSet.shopMoney.amount,
    currency: node.totalPriceSet.shopMoney.currencyCode,
    financial_status: node.financialStatus?.toLowerCase() ?? "",
    fulfillment_status: node.fulfillmentStatus?.toLowerCase() ?? null,
    created_at: node.createdAt,
    line_items: node.lineItems.edges.map(({ node: li }) => ({
      title: li.title,
      quantity: li.quantity,
      price: li.originalUnitPriceSet.shopMoney.amount,
    })),
    customer: node.shippingAddress
      ? { first_name: node.shippingAddress.firstName, last_name: node.shippingAddress.lastName, email: node.email }
      : null,
  }));

  return { orders };
}

const ORDER_LOOKUP_QUERY = `
  query lookupOrders($query: String!) {
    orders(first: 5, query: $query) {
      edges {
        node {
          name
          phone
          createdAt
          fulfillmentStatus
          financialStatus
          lineItems(first: 10) {
            edges { node { title quantity } }
          }
          fulfillments(first: 5) {
            status
            updatedAt
            trackingInfo { number url }
          }
        }
      }
    }
  }
`;

export interface OrderLookupResult {
  orderNumber: string;
  phone: string | null;
  createdAt: string;
  fulfillmentStatus: string | null;
  financialStatus: string;
  items: { title: string; quantity: number }[];
  trackingNumber: string | null;
  trackingUrl: string | null;
}

export async function lookupOrders(searchQuery: string): Promise<OrderLookupResult[]> {
  // Try local DB first — fast and works without live Shopify API
  const localResults = await lookupOrdersFromCache(searchQuery);
  if (localResults.length > 0) return localResults;

  // Fall back to live Shopify API
  const data = await shopifyGraphQL<{
    orders: { edges: { node: {
      name: string; phone: string | null; createdAt: string;
      fulfillmentStatus: string | null; financialStatus: string;
      lineItems: { edges: { node: { title: string; quantity: number } }[] };
      fulfillments: { status: string; updatedAt: string; trackingInfo: { number: string; url: string }[] }[];
    } }[] };
  }>(ORDER_LOOKUP_QUERY, { query: searchQuery });

  return data.orders.edges.map(({ node }) => {
    const lastFulfillment = node.fulfillments[node.fulfillments.length - 1] ?? null;
    const tracking = lastFulfillment?.trackingInfo?.[0] ?? null;
    return {
      orderNumber: node.name,
      phone: node.phone ?? null,
      createdAt: node.createdAt,
      fulfillmentStatus: node.fulfillmentStatus ?? null,
      financialStatus: node.financialStatus,
      items: node.lineItems.edges.map(({ node: li }) => ({ title: li.title, quantity: li.quantity })),
      
      trackingNumber: tracking?.number ?? null,
      trackingUrl: tracking?.url ?? null,
    };
  });
}

async function lookupOrdersFromCache(searchQuery: string): Promise<OrderLookupResult[]> {
  let rows: Awaited<ReturnType<typeof db.shopifyOrderCache.findMany>> = [];

  if (searchQuery.startsWith("name:#")) {
    const num = searchQuery.replace("name:#", "").trim();
    rows = await db.shopifyOrderCache.findMany({ where: { orderNumber: num }, take: 5 });
  } else if (searchQuery.startsWith("phone:")) {
    const phone = searchQuery.replace("phone:", "").trim().replace(/[^0-9]/g, "");
    // Match last 9 digits to handle country-code variations
    const suffix = phone.slice(-9);
    rows = await db.shopifyOrderCache.findMany({
      where: { customerPhone: { endsWith: suffix } },
      orderBy: { createdAt: "desc" },
      take: 5,
    });
  } else {
    // Name search — not supported in cache, let Shopify handle it
    return [];
  }

  if (!rows.length) return [];

  return rows.map((r) => {
    const items = (r.lineItemsJson as { title: string; quantity: number }[]) ?? [];
    return {
      orderNumber: `#${r.orderNumber}`,
      phone: r.customerPhone ?? null,
      createdAt: r.createdAt.toISOString(),
      fulfillmentStatus: r.fulfillmentStatus ?? null,
      financialStatus: r.status,
      items: items.map((i) => ({ title: i.title, quantity: i.quantity })),
      
      trackingNumber: r.trackingNumber ?? null,
      trackingUrl: r.trackingUrl ?? null,
    };
  });
}

type OrderNode = {
  id: string; name: string; email: string | null; phone: string | null;
  displayFinancialStatus: string; displayFulfillmentStatus: string | null; createdAt: string;
  totalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  totalShippingPriceSet: { shopMoney: { amount: string } } | null;
  shippingAddress: { firstName: string; lastName: string; phone: string } | null;
  lineItems: { edges: { node: { title: string; quantity: number; sku: string | null; variant: { title: string; sku: string | null } | null } }[] };
  fulfillments: { status: string; trackingInfo: { number: string; url: string }[] }[];
};

const ORDER_FIELDS = `
  id name email phone createdAt
  displayFinancialStatus displayFulfillmentStatus
  totalPriceSet { shopMoney { amount currencyCode } }
  totalShippingPriceSet { shopMoney { amount } }
  shippingAddress { firstName lastName phone }
  lineItems(first: 20) { edges { node { title quantity sku variant { title sku } } } }
  fulfillments(first: 5) { status trackingInfo { number url } }
`;

async function upsertOrderNode(node: OrderNode) {
  const lastFulfillment = node.fulfillments[node.fulfillments.length - 1] ?? null;
  const tracking = lastFulfillment?.trackingInfo?.[0] ?? null;
  const shipping = node.shippingAddress as { firstName?: string; lastName?: string; phone?: string } | null;
  const customerName = shipping ? `${shipping.firstName ?? ""} ${shipping.lastName ?? ""}`.trim() : null;
  const payment = node.displayFinancialStatus as string;
  const fulfillment = node.displayFulfillmentStatus as string ?? null;
  const status = `${payment} / ${fulfillment ?? "UNFULFILLED"}`;

  const shippingPrice = parseFloat(node.totalShippingPriceSet?.shopMoney?.amount ?? "0") || 0;
  const lineItemsJson = { customerName, items: node.lineItems.edges.map(({ node: li }) => ({ title: li.title, quantity: li.quantity, variantTitle: li.variant?.title && li.variant.title !== "Default Title" ? li.variant.title : undefined, sku: li.sku ?? li.variant?.sku ?? undefined })) };

  await db.shopifyOrderCache.upsert({
    where: { id: node.id },
    update: {
      status, fulfillmentStatus: fulfillment,
      shippingPrice,
      trackingNumber: tracking?.number ?? null, trackingUrl: tracking?.url ?? null,
      lineItemsJson,
      syncedAt: new Date(),
    },
    create: {
      id: node.id, orderNumber: node.name.replace("#", ""),
      customerEmail: node.email ?? null,
      customerPhone: (node.phone as string | null) ?? shipping?.phone ?? null,
      totalPrice: parseFloat(node.totalPriceSet.shopMoney.amount),
      shippingPrice,
      currency: node.totalPriceSet.shopMoney.currencyCode,
      status, fulfillmentStatus: fulfillment,
      trackingNumber: tracking?.number ?? null, trackingUrl: tracking?.url ?? null,
      lineItemsJson,
      createdAt: new Date(node.createdAt),
    },
  });

  // Auto-mark inventory items as SOLD when the order is paid
  if (payment.toLowerCase().includes("paid")) {
    const orderNum = node.name.replace("#", "");
    await db.inventoryItem.updateMany({
      where: { orderNo: orderNum, status: { not: "SOLD" } },
      data: { status: "SOLD" },
    });
  }
}

export async function syncOrdersToCache() {
  let cursor: string | null = null;
  let hasNextPage = true;
  let totalSynced = 0;

  while (hasNextPage) {
    const afterClause: string = cursor ? `, after: "${cursor}"` : "";
    const data = await shopifyGraphQL<{
      orders: { pageInfo: { hasNextPage: boolean; endCursor: string }; edges: { node: OrderNode }[] };
    }>(`
      query {
        orders(first: 250${afterClause}, sortKey: CREATED_AT, reverse: true) {
          pageInfo { hasNextPage endCursor }
          edges { node { ${ORDER_FIELDS} } }
        }
      }
    `);

    for (const { node } of data.orders.edges) {
      await upsertOrderNode(node);
      totalSynced++;
    }

    hasNextPage = data.orders.pageInfo.hasNextPage;
    cursor = data.orders.pageInfo.endCursor;
  }

  return totalSynced;
}

// ─── Analytics ────────────────────────────────────────────────────────────────

export type AnalyticsRange = "all" | "today" | "yesterday" | "week" | "month";

function shopifyqlDateClause(range: AnalyticsRange): string {
  switch (range) {
    case "today":     return " SINCE today UNTIL today";
    case "yesterday": return " SINCE -1d UNTIL -1d";
    case "week":      return " SINCE -6d UNTIL today";
    case "month":     return " SINCE -29d UNTIL today";
    default:          return " SINCE -365d UNTIL today"; // "all" — Shopify requires a date range
  }
}

function dbDateFilter(range: AnalyticsRange): { gte?: Date; lt?: Date } | undefined {
  const now = new Date();
  switch (range) {
    case "today": {
      const start = new Date(now); start.setHours(0, 0, 0, 0);
      return { gte: start };
    }
    case "yesterday": {
      const start = new Date(now); start.setDate(start.getDate() - 1); start.setHours(0, 0, 0, 0);
      const end = new Date(now); end.setHours(0, 0, 0, 0);
      return { gte: start, lt: end };
    }
    case "week": {
      const start = new Date(now); start.setDate(start.getDate() - 6); start.setHours(0, 0, 0, 0);
      return { gte: start };
    }
    case "month": {
      const start = new Date(now); start.setDate(start.getDate() - 29); start.setHours(0, 0, 0, 0);
      return { gte: start };
    }
    default: return undefined;
  }
}

async function shopifyqlViews(range: AnalyticsRange): Promise<Map<string, number>> {
  const dateClause = shopifyqlDateClause(range);
  // Explicitly include landing_page_path in SHOW so it always appears in columnHeaders
  const q = `FROM sessions SHOW landing_page_path, sessions GROUP BY landing_page_path ORDER BY sessions DESC LIMIT 250${dateClause}`;

  try {
    const data = await shopifyGraphQL<{
      shopifyqlTableQuery?: {
        tableData?: {
          columnHeaders: { name: string }[];
          rowData?: string[][];
          unformattedData?: string[][];
        };
        parseErrors?: { code: string; message: string }[];
      };
    }>(`
      mutation ShopifyqlViews($q: String!) {
        shopifyqlTableQuery(query: $q) {
          tableData { columnHeaders { name } rowData unformattedData }
          parseErrors { code message }
        }
      }
    `, { q });

    const parseErrors = data?.shopifyqlTableQuery?.parseErrors;
    if (parseErrors?.length) {
      console.error("ShopifyQL parse errors:", JSON.stringify(parseErrors));
      return new Map();
    }

    const td = data?.shopifyqlTableQuery?.tableData;
    if (!td) {
      console.error("ShopifyQL sessions: tableData is null/undefined");
      return new Map();
    }

    const headers = td.columnHeaders.map((h) => h.name);
    const urlIdx = headers.findIndex((h) => h === "landing_page_path" || h === "landing_page_url" || h === "page_path");
    const sessIdx = headers.findIndex((h) => h === "sessions");

    if (urlIdx === -1 || sessIdx === -1) {
      console.error("ShopifyQL sessions: unexpected headers:", JSON.stringify(headers));
      return new Map();
    }

    // Prefer unformattedData (raw numbers) over rowData (formatted strings)
    const rows: string[][] = td.unformattedData ?? td.rowData ?? [];

    const views = new Map<string, number>();
    for (const row of rows) {
      const url = String(row[urlIdx] ?? "");
      const match = url.match(/(?:^|\/)products\/([^/?#]+)/);
      if (match) {
        const handle = match[1];
        views.set(handle, (views.get(handle) ?? 0) + parseInt(row[sessIdx] ?? "0", 10));
      }
    }
    return views;
  } catch (err) {
    console.error("shopifyqlViews error:", err);
    return new Map();
  }
}

async function dbOrderCounts(range: AnalyticsRange): Promise<Map<string, number>> {
  const dateFilter = dbDateFilter(range);
  const orders = await db.shopifyOrderCache.findMany({
    where: dateFilter ? { createdAt: dateFilter } : undefined,
    select: { lineItemsJson: true },
  });

  const counts = new Map<string, number>();
  for (const order of orders) {
    const json = order.lineItemsJson as { items?: { title: string; quantity?: number }[] };
    for (const item of json?.items ?? []) {
      if (item.title) counts.set(item.title, (counts.get(item.title) ?? 0) + (item.quantity ?? 1));
    }
  }
  return counts;
}

export async function debugShopifyQL(queries: string[]): Promise<{ token: string; results: { q: string; httpStatus: number; response: unknown }[] }> {
  const accessToken = await getAccessToken();
  const maskedToken = accessToken.slice(0, 6) + "…" + accessToken.slice(-4);
  const url = `https://${SHOPIFY_DOMAIN}/admin/api/${API_VERSION}/graphql.json`;

  const mutation = `mutation TestShopifyQL($q: String!) {
    shopifyqlTableQuery(query: $q) {
      tableData { columnHeaders { name } rowData unformattedData }
      parseErrors { code message }
    }
  }`;

  const results = [];
  for (const q of queries) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "X-Shopify-Access-Token": accessToken, "Content-Type": "application/json" },
        body: JSON.stringify({ query: mutation, variables: { q } }),
      });
      const json = await res.json();
      results.push({ q, httpStatus: res.status, response: json });
    } catch (err) {
      results.push({ q, httpStatus: 0, response: { error: String(err) } });
    }
  }
  return { token: maskedToken, results };
}

export async function getProductRawAnalytics(range: AnalyticsRange = "all"): Promise<{
  orderCounts: Map<string, number>;   // keyed by product title
  viewsByHandle: Map<string, number>; // keyed by product handle
}> {
  const [orderCounts, viewsByHandle] = await Promise.all([
    dbOrderCounts(range),
    shopifyqlViews(range),
  ]);
  return { orderCounts, viewsByHandle };
}

export async function getLocations(): Promise<{ locations: { id: string; name: string }[] }> {
  const data = await shopifyGraphQL<{
    locations: { edges: { node: { id: string; name: string } }[] };
  }>(`query { locations(first: 10) { edges { node { id name } } } }`);
  return {
    locations: data.locations.edges.map(({ node }) => ({ id: node.id, name: node.name })),
  };
}

export async function getInventoryLevels(locationId: string) {
  const locGid = locationId.startsWith("gid://") ? locationId : `gid://shopify/Location/${locationId}`;
  const data = await shopifyGraphQL<{
    location: {
      inventoryLevels: {
        edges: { node: { item: { id: string }; quantities: { quantity: number }[] } }[];
      };
    };
  }>(`
    query getInventoryLevels($locationId: ID!) {
      location(id: $locationId) {
        inventoryLevels(first: 250) {
          edges {
            node {
              item { id }
              quantities(names: ["available"]) { quantity }
            }
          }
        }
      }
    }
  `, { locationId: locGid });

  const numericLocId = parseInt(locationId.replace("gid://shopify/Location/", ""));
  const inventory_levels: InventoryLevel[] = data.location.inventoryLevels.edges.map(({ node }) => ({
    inventory_item_id: parseInt(node.item.id.replace("gid://shopify/InventoryItem/", "")),
    location_id: numericLocId,
    available: node.quantities[0]?.quantity ?? 0,
  }));

  return { inventory_levels };
}

export async function setInventoryLevel(inventoryItemId: string, locationId: string, available: number) {
  const itemGid = inventoryItemId.startsWith("gid://")
    ? inventoryItemId
    : `gid://shopify/InventoryItem/${inventoryItemId}`;
  const locGid = locationId.startsWith("gid://")
    ? locationId
    : `gid://shopify/Location/${locationId}`;

  await shopifyGraphQL<{ inventorySetQuantities: { userErrors: { field: string[]; message: string }[] } }>(`
    mutation setInventory($input: InventorySetQuantitiesInput!) {
      inventorySetQuantities(input: $input) {
        userErrors { field message }
      }
    }
  `, {
    input: {
      name: "available",
      reason: "correction",
      quantities: [{ inventoryItemId: itemGid, locationId: locGid, quantity: available }],
    },
  });
}

// ─── Order Detail ─────────────────────────────────────────────────────────────

export interface OrderDetail {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  createdAt: string;
  note: string | null;
  tags: string[];
  financialStatus: string;
  fulfillmentStatus: string | null;
  total: string;
  subtotal: string;
  shipping: string;
  discounts: string;
  tax: string;
  currency: string;
  shippingAddress: {
    name: string;
    address1: string | null;
    address2: string | null;
    city: string | null;
    province: string | null;
    country: string | null;
    zip: string | null;
    phone: string | null;
  } | null;
  lineItems: {
    title: string;
    quantity: number;
    unitPrice: string;
    lineTotal: string;
    variantTitle: string | null;
    sku: string | null;
  }[];
  fulfillments: {
    status: string;
    trackingNumber: string | null;
    trackingUrl: string | null;
    company: string | null;
  }[];
  transactions: {
    gateway: string;
    kind: string;
    status: string;
    amount: string;
  }[];
  discountCodes: string[];
}

const ORDER_DETAIL_QUERY = `
  query getOrderDetail($id: ID!) {
    order(id: $id) {
      id
      name
      email
      phone
      createdAt
      note
      tags
      displayFinancialStatus
      displayFulfillmentStatus
      totalPriceSet { shopMoney { amount currencyCode } }
      subtotalPriceSet { shopMoney { amount } }
      totalShippingPriceSet { shopMoney { amount } }
      totalDiscountsSet { shopMoney { amount } }
      totalTaxSet { shopMoney { amount } }
      shippingAddress {
        firstName lastName address1 address2 city province country zip phone
      }
      customer { firstName lastName defaultEmailAddress { emailAddress } defaultPhoneNumber { phoneNumber } }
      lineItems(first: 50) {
        edges {
          node {
            title
            quantity
            sku
            originalUnitPriceSet { shopMoney { amount } }
            variant { title sku }
          }
        }
      }
      fulfillments(first: 5) {
        status
        updatedAt
        trackingInfo { number url company }
      }
      transactions(first: 10) {
        gateway
        kind
        status
        amountSet { shopMoney { amount } }
      }
      discountCodes
    }
  }
`;

export async function fetchOrderDetail(numericId: string): Promise<OrderDetail> {
  const gid = `gid://shopify/Order/${numericId}`;

  const data = await shopifyGraphQL<{
    order: {
      id: string;
      name: string;
      email: string | null;
      phone: string | null;
      createdAt: string;
      note: string | null;
      tags: string[];
      displayFinancialStatus: string;
      displayFulfillmentStatus: string | null;
      totalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
      subtotalPriceSet: { shopMoney: { amount: string } } | null;
      totalShippingPriceSet: { shopMoney: { amount: string } } | null;
      totalDiscountsSet: { shopMoney: { amount: string } } | null;
      totalTaxSet: { shopMoney: { amount: string } } | null;
      shippingAddress: {
        firstName: string; lastName: string;
        address1: string | null; address2: string | null;
        city: string | null; province: string | null;
        country: string | null; zip: string | null; phone: string | null;
      } | null;
      customer: {
        firstName: string; lastName: string;
        defaultEmailAddress: { emailAddress: string | null } | null;
        defaultPhoneNumber: { phoneNumber: string | null } | null;
      } | null;
      lineItems: {
        edges: {
          node: {
            title: string;
            quantity: number;
            sku: string | null;
            originalUnitPriceSet: { shopMoney: { amount: string } };
            variant: { title: string; sku: string | null } | null;
          };
        }[];
      };
      fulfillments: {
        status: string;
        updatedAt: string;
        trackingInfo: { number: string; url: string; company: string | null }[];
      }[];
      transactions: {
        gateway: string;
        kind: string;
        status: string;
        amountSet: { shopMoney: { amount: string } };
      }[];
      discountCodes: string[];
    } | null;
  }>(ORDER_DETAIL_QUERY, { id: gid });

  const node = data.order;
  if (!node) throw new Error(`Order ${numericId} not found`);

  const addr = node.shippingAddress;
  const currency = node.totalPriceSet.shopMoney.currencyCode;

  return {
    id: node.id,
    name: node.name,
    email: node.email ?? node.customer?.defaultEmailAddress?.emailAddress ?? null,
    phone: node.phone ?? node.customer?.defaultPhoneNumber?.phoneNumber ?? null,
    createdAt: node.createdAt,
    note: node.note ?? null,
    tags: node.tags,
    financialStatus: node.displayFinancialStatus,
    fulfillmentStatus: node.displayFulfillmentStatus ?? null,
    total: node.totalPriceSet.shopMoney.amount,
    subtotal: node.subtotalPriceSet?.shopMoney.amount ?? "0",
    shipping: node.totalShippingPriceSet?.shopMoney.amount ?? "0",
    discounts: node.totalDiscountsSet?.shopMoney.amount ?? "0",
    tax: node.totalTaxSet?.shopMoney.amount ?? "0",
    currency,
    shippingAddress: addr
      ? {
          name: `${addr.firstName} ${addr.lastName}`.trim(),
          address1: addr.address1,
          address2: addr.address2,
          city: addr.city,
          province: addr.province,
          country: addr.country,
          zip: addr.zip,
          phone: addr.phone,
        }
      : null,
    lineItems: node.lineItems.edges.map(({ node: li }) => {
      const unitPrice = li.originalUnitPriceSet.shopMoney.amount;
      const lineTotal = (parseFloat(unitPrice) * li.quantity).toFixed(2);
      const variantTitle =
        li.variant?.title && li.variant.title !== "Default Title"
          ? li.variant.title
          : null;
      return {
        title: li.title,
        quantity: li.quantity,
        unitPrice,
        lineTotal,
        variantTitle,
        sku: li.sku ?? li.variant?.sku ?? null,
      };
    }),
    fulfillments: node.fulfillments.map((f) => {
      const tracking = f.trackingInfo[0] ?? null;
      return {
        status: f.status,
        trackingNumber: tracking?.number ?? null,
        trackingUrl: tracking?.url ?? null,
        company: tracking?.company ?? null,
      };
    }),
    transactions: node.transactions
      .filter((t) => t.kind === "SALE" || t.kind === "CAPTURE")
      .map((t) => ({
        gateway: t.gateway,
        kind: t.kind,
        status: t.status,
        amount: t.amountSet.shopMoney.amount,
      })),
    discountCodes: node.discountCodes ?? [],
  };
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ShopifyProduct {
  id: number;
  title: string;
  handle: string;
  status: string;
  body_html: string;
  tags: string;
  product_type: string;
  vendor: string;
  variants: ShopifyVariant[];
  images: { src: string; alt: string | null }[];
}

export interface ShopifyVariant {
  id: number;
  title: string;
  price: string;
  compare_at_price?: string | null;
  sku: string;
  inventory_quantity: number;
  /** Shopify's own verdict: accounts for untracked stock and "continue selling when out of stock". */
  available_for_sale?: boolean;
  inventory_tracked?: boolean;
  inventory_policy?: string;
  inventory_item_id: number;
  image?: { src: string; alt: string | null } | null;
  selectedOptions?: { name: string; value: string }[];
}

export interface ShopifyOrder {
  id: number;
  order_number: number;
  email: string;
  phone: string | null;
  total_price: string;
  currency: string;
  financial_status: string;
  fulfillment_status: string | null;
  created_at: string;
  line_items: { title: string; quantity: number; price: string }[];
  customer: { first_name: string; last_name: string; email: string } | null;
}

export interface InventoryLevel {
  inventory_item_id: number;
  location_id: number;
  available: number;
}

// ─── Automatic order sync ─────────────────────────────────────────────────────
// Orders arrive by Shopify webhooks (push, a few KB each — no polling). These
// two helpers keep that reliable from a light scheduled job.

// Light safety net: one request for orders created or changed in the last
// few days, instead of re-downloading every order.
export async function syncRecentOrders(days = 3): Promise<number> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const data = await shopifyGraphQL<{ orders: { edges: { node: OrderNode }[] } }>(
    `query recentOrders($q: String!) {
      orders(first: 100, query: $q, sortKey: UPDATED_AT, reverse: true) {
        edges { node { ${ORDER_FIELDS} } }
      }
    }`,
    { q: `updated_at:>=${since}` },
  );
  for (const { node } of data.orders.edges) await upsertOrderNode(node);
  return data.orders.edges.length;
}

// (Fulfillment topics need an extra scope; ORDERS_UPDATED already fires on
// shipping/tracking changes.)
const WEBHOOK_TOPICS = [
  "ORDERS_CREATE", "ORDERS_UPDATED", "ORDERS_PAID", "ORDERS_FULFILLED",
  "PRODUCTS_CREATE", "PRODUCTS_UPDATE", "PRODUCTS_DELETE",
] as const;

// Webhook calls use a current API version, where the address field is `uri`.
const WEBHOOK_API_VERSION = "2026-10";
type WebhookNode = { id: string; topic: string; uri: string };

// Makes sure Shopify sends order/product webhooks to this site's current
// address — re-points any left on an old domain and registers missing ones.
export async function ensureShopifyWebhooks(appUrl: string): Promise<{ ok: string[]; created: string[]; repointed: string[]; errors: string[] }> {
  const uri = `${appUrl.replace(/\/$/, "")}/api/webhooks/shopify`;
  const data = await shopifyGraphQL<{ webhookSubscriptions: { nodes: WebhookNode[] } }>(
    `query { webhookSubscriptions(first: 100) { nodes { id topic uri } } }`,
    undefined,
    WEBHOOK_API_VERSION,
  );
  const existing = data.webhookSubscriptions.nodes;
  const result = { ok: [] as string[], created: [] as string[], repointed: [] as string[], errors: [] as string[] };

  for (const topic of WEBHOOK_TOPICS) {
    const subs = existing.filter((w) => w.topic === topic);
    if (subs.some((w) => w.uri === uri)) {
      result.ok.push(topic);
      continue;
    }
    const stale = subs.find((w) => w.uri.startsWith("https://"));
    if (stale) {
      const r = await shopifyGraphQL<{ webhookSubscriptionUpdate: { userErrors: { message: string }[] } }>(
        `mutation repoint($id: ID!, $uri: String!) {
          webhookSubscriptionUpdate(id: $id, webhookSubscription: { uri: $uri }) { userErrors { message } }
        }`,
        { id: stale.id, uri },
        WEBHOOK_API_VERSION,
      );
      const err = r.webhookSubscriptionUpdate.userErrors[0]?.message;
      if (err) result.errors.push(`${topic}: ${err}`); else result.repointed.push(topic);
    } else {
      const r = await shopifyGraphQL<{ webhookSubscriptionCreate: { userErrors: { message: string }[] } }>(
        `mutation add($topic: WebhookSubscriptionTopic!, $uri: String!) {
          webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri, format: JSON }) { userErrors { message } }
        }`,
        { topic, uri },
        WEBHOOK_API_VERSION,
      );
      const err = r.webhookSubscriptionCreate.userErrors[0]?.message;
      if (err) result.errors.push(`${topic}: ${err}`); else result.created.push(topic);
    }
  }
  return result;
}

// Fetch one order and store it exactly like the full sync does (same id
// format and line-item shape). Used by order/fulfillment webhooks.
export async function syncOrderById(orderGid: string): Promise<boolean> {
  const data = await shopifyGraphQL<{ order: OrderNode | null }>(
    `query one($id: ID!) { order(id: $id) { ${ORDER_FIELDS} } }`,
    { id: orderGid },
  );
  if (!data.order) return false;
  await upsertOrderNode(data.order);
  return true;
}

// Older webhook handling stored orders under their numeric id, duplicating
// rows the sync stores under the gid. Remove those duplicates.
export async function removeDuplicateOrders(): Promise<number> {
  const numeric = await db.shopifyOrderCache.findMany({
    where: { NOT: { id: { startsWith: "gid://" } } },
    select: { id: true, orderNumber: true },
  });
  let removed = 0;
  for (const row of numeric) {
    const twin = await db.shopifyOrderCache.findUnique({ where: { id: `gid://shopify/Order/${row.id}` }, select: { id: true } });
    if (twin) {
      await db.shopifyOrderCache.delete({ where: { id: row.id } });
      removed++;
    }
  }
  return removed;
}
