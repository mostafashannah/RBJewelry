"use client";
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import {
  Plus, Camera, X, Scale, Tag, Package, Loader2, CheckCircle,
  Trash2, Edit2, Upload, FileSpreadsheet, Sparkles, AlertCircle,
  TrendingUp, RefreshCw, Hash, ShoppingBag, LayoutGrid, List, Download, Search,
  Settings, Zap,
} from "lucide-react";

const CATEGORIES = ["Ring", "Necklace", "Bracelet", "Earrings", "Anklet", "Set", "Other"];
const MATERIALS = ["Silver 925", "Gold 18k Plated", "Other"];
const COLORS_LIST = ["Silver", "Gold", "Rose Gold", "Black", "White", "Blue", "Red", "Green", "Pink", "Purple", "Mixed"];

// SKU system
const CAT_PREFIX: Record<string, string> = {
  Ring: "R", Earrings: "E", Necklace: "N", Bracelet: "B", Set: "S", Anklet: "A", Other: "O",
};
const COLOR_CODES = [
  { code: "SL", label: "Silver", display: "Silver" },
  { code: "GD", label: "Gold", display: "Gold" },
  { code: "G",  label: "Green", display: "Green" },
  { code: "R",  label: "Red",   display: "Red" },
  { code: "B",  label: "Blue",  display: "Blue" },
  { code: "P",  label: "Pink",  display: "Pink" },
  { code: "C",  label: "Clear", display: "White" },
  { code: "RG", label: "Rose Gold", display: "Rose Gold" },
  { code: "BK", label: "Black", display: "Black" },
];
const RING_SIZES = ["5", "6", "7", "8", "9", "10", "OS"];
const SIZE_CATS = ["Ring", "Bracelet", "Anklet"];

function sizeFromItem(item: { size?: string | null; sku?: string | null }): string | null {
  if (item.size) return item.size;
  if (!item.sku) return null;
  const parts = item.sku.split("-");
  const last = parts[parts.length - 1];
  return /^\d+$/.test(last) ? last : null;
}

// Parse Shopify product title → base name + embedded size/color
function parseProductTitle(title: string): { baseName: string; embeddedOpt1: string; embeddedOpt2: string } {
  const isSz = (s: string) => /^\d+$/.test(s.trim()) || /^(OS|One Size|XS|S|M|L|XL)$/i.test(s.trim());
  let opt1 = "", opt2 = "", t = title;
  const pm = t.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (pm) {
    t = pm[1].trim();
    const paren = pm[2].trim();
    const parts = paren.split(/\s*\/\s*/);
    if (parts.length >= 2) {
      if (isSz(parts[1])) { opt1 = parts[1].trim(); opt2 = parts[0].trim(); }
      else if (isSz(parts[0])) { opt1 = parts[0].trim(); opt2 = parts[1].trim(); }
      else { opt1 = parts[0].trim(); opt2 = parts[1].trim(); }
    } else if (isSz(paren)) { opt1 = paren; }
    else { opt2 = paren; }
    const di = t.indexOf(" — ");
    if (di > 0) t = t.slice(0, di).trim();
  }
  return { baseName: t.trim() || title.trim(), embeddedOpt1: opt1, embeddedOpt2: opt2 };
}

// Parse variant title like "6 / Silver" → { opt1: size, opt2: color }
function parseVariantTitle(vt: string, fo1: string, fo2: string): { opt1: string; opt2: string } {
  const isSz = (s: string) => /^\d+$/.test(s.trim()) || /^(OS|One Size|XS|S|M|L|XL)$/i.test(s.trim());
  const parts = vt.split(/\s*\/\s*/);
  if (parts.length >= 2) {
    if (isSz(parts[1])) return { opt1: parts[1].trim(), opt2: parts[0].trim() };
    if (isSz(parts[0])) return { opt1: parts[0].trim(), opt2: parts[1].trim() };
    return { opt1: parts[0].trim(), opt2: parts[1].trim() };
  }
  if (isSz(parts[0])) return { opt1: parts[0].trim(), opt2: fo2 };
  return { opt1: fo1, opt2: parts[0].trim() };
}

interface CostSettings {
  metal: { markupPct: number };
  manufacturing: { mode: "percentage" | "per_gram"; pct: number; perGram: number };
  plating: Record<string, number>;
  packaging: { fixed: number };
  transportation: { fixed: number };
  usdEgpRate: number;
}

const DEFAULT_COST_SETTINGS: CostSettings = {
  metal: { markupPct: 10 },
  manufacturing: { mode: "percentage", pct: 10, perGram: 5 },
  plating: { Ring: 15, Earrings: 20, Necklace: 25, Bracelet: 20, Anklet: 15, Set: 30, Other: 10 },
  packaging: { fixed: 75 },
  transportation: { fixed: 0 },
  usdEgpRate: 50,
};

type AddMode = "existing" | "new-color" | "new";
type ShopifyVariantEntry = { title: string; sku: string; price: number; qty: number; weightG: number };
type ShopifyProductEntry = { id: string; title: string; imageUrl: string | null; variants: ShopifyVariantEntry[]; defaultSku: string; defaultPrice: number; defaultWeightG: number };
type ShopifyGroupOption = { opt1: string; opt2: string; sku: string; price: number; weightG: number };
type ShopifyGroup = { baseName: string; imageUrl: string | null; options: ShopifyGroupOption[] };
type SkuMeta = {
  byCategory: Record<string, Array<{ id: string; name: string; sku: string | null; priceEGP: number | null }>>;
  nextNumbers: Record<string, number>;
  shopifyProducts: ShopifyProductEntry[];
};
const STATUSES = ["IN_STOCK", "SOLD", "RESERVED", "DAMAGED"] as const;
const STATUS_LABELS: Record<string, string> = { IN_STOCK: "In Stock", SOLD: "Sold", RESERVED: "Reserved", DAMAGED: "Damaged" };
const STATUS_COLORS: Record<string, string> = {
  IN_STOCK: "bg-emerald-50 text-emerald-700",
  SOLD: "bg-zinc-100 text-zinc-500",
  RESERVED: "bg-amber-50 text-amber-700",
  DAMAGED: "bg-red-50 text-red-600",
};

interface Item {
  id: string; name: string; sku: string | null; category: string; material: string;
  weightG: number; colors: string[]; size: string | null; quantity: number;
  costEGP: number | null;
  metalCostEGP: number | null; platingCostEGP: number | null; stoneCostEGP: number | null;
  manufacturingCostEGP: number | null; transportationCostEGP: number | null;
  packagingCostEGP: number | null;
  priceEGP: number | null; photoUrl: string | null; status: string;
  orderNo: string | null; notes: string | null; createdAt: string;
}

interface SilverData {
  totalItems: number; totalWeightG: number; pureSilverG: number;
  totalListingValueEGP: number;
  spot: { pricePerOzUSD: number; pricePerGramUSD: number; silverValueUSD: number } | null;
  egypt?: { perGram999: number; perGram925: number; source: string } | null;
  usdEgpRate: number | null;
  soldItems: number; soldTotalWeightG: number; soldTotalCostEGP: number;
  soldTotalPriceEGP: number;
  soldMetalCostEGP: number | null;
}

const emptyForm = {
  name: "", sku: "", category: CATEGORIES[0], material: MATERIALS[0],
  weightG: "", colors: [] as string[], size: "", quantity: "1",
  metalCostEGP: "", platingCostEGP: "", stoneCostEGP: "",
  manufacturingCostEGP: "", transportationCostEGP: "", packagingCostEGP: "",
  priceEGP: "", orderNo: "", notes: "",
};

export default function InventoryPage() {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ ...emptyForm });
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [aiHints, setAiHints] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [filterStatus, setFilterStatus] = useState("all");
  const [editItem, setEditItem] = useState<Item | null>(null);
  const [silver, setSilver] = useState<SilverData | null>(null);
  const [silverLoading, setSilverLoading] = useState(false);
  const [view, setView] = useState<"grid" | "list">("list");
  const fileRef = useRef<HTMLInputElement>(null);
  const weightManuallyEditedRef = useRef(false);

  // Import sheet state
  const [showImport, setShowImport] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPreview, setImportPreview] = useState<Record<string, unknown>[] | null>(null);
  const [importTotal, setImportTotal] = useState(0);
  const [importing, setImporting] = useState(false);
  const [importDone, setImportDone] = useState<number | null>(null);
  const importFileRef = useRef<HTMLInputElement>(null);
  const [exportLoading, setExportLoading] = useState(false);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [shopifySuggestions, setShopifySuggestions] = useState<{ id: string; title: string; priceMin: number; imageUrl?: string | null }[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const suggTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);
  // Settings
  const [showSettings, setShowSettings] = useState(false);
  const [costSettings, setCostSettings] = useState<CostSettings>(DEFAULT_COST_SETTINGS);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [draftSettings, setDraftSettings] = useState<CostSettings>(DEFAULT_COST_SETTINGS);
  // Smart add mode
  const [addMode, setAddMode] = useState<AddMode>("existing");
  const [skuMeta, setSkuMeta] = useState<SkuMeta | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<SkuMeta["byCategory"][string][0] | null>(null);
  const [selectedColorCode, setSelectedColorCode] = useState("");
  const [selectedSize, setSelectedSize] = useState("");
  // For "existing" mode — driven by real Shopify variant data grouped by base name
  const [selectedBaseName, setSelectedBaseName] = useState("");
  const [selectedOpt1, setSelectedOpt1] = useState("");
  const [selectedOpt2, setSelectedOpt2] = useState("");

  const fetchSkuMeta = useCallback(async () => {
    const res = await fetch("/api/inventory/sku-meta");
    const data = await res.json();
    setSkuMeta(data);
  }, []);

  const fetchSettings = useCallback(async () => {
    const res = await fetch("/api/inventory/settings");
    const raw = await res.json();
    // Merge with defaults so new fields are always present.
    // Two separate spreads so costSettings and draftSettings never share a reference
    // (shared reference prevents the auto-fill effect from re-running on settings save)
    setCostSettings({ ...DEFAULT_COST_SETTINGS, ...raw });
    setDraftSettings({ ...DEFAULT_COST_SETTINGS, ...raw });
  }, []);

  // Group Shopify products by cleaned base name for the "existing" picker
  const shopifyGroups = useMemo<Map<string, ShopifyGroup>>(() => {
    const map = new Map<string, ShopifyGroup>();
    for (const p of (skuMeta?.shopifyProducts ?? [])) {
      const { baseName, embeddedOpt1, embeddedOpt2 } = parseProductTitle(p.title);
      if (!map.has(baseName)) map.set(baseName, { baseName, imageUrl: p.imageUrl, options: [] });
      const g = map.get(baseName)!;
      if (!g.imageUrl && p.imageUrl) g.imageUrl = p.imageUrl;
      const realVariants = p.variants.filter((v) => v.title && v.title !== "Default Title");
      if (realVariants.length > 0) {
        for (const v of realVariants) {
          const { opt1, opt2 } = parseVariantTitle(v.title, embeddedOpt1, embeddedOpt2);
          if (!g.options.some((o) => o.opt1 === opt1 && o.opt2 === opt2))
            g.options.push({ opt1, opt2, sku: v.sku, price: v.price, weightG: v.weightG });
        }
      } else {
        if (!g.options.some((o) => o.opt1 === embeddedOpt1 && o.opt2 === embeddedOpt2))
          g.options.push({ opt1: embeddedOpt1, opt2: embeddedOpt2, sku: p.defaultSku, price: p.defaultPrice, weightG: p.defaultWeightG });
      }
    }
    return map;
  }, [skuMeta]);

  const load = useCallback(async (q?: string) => {
    setLoading(true);
    setLoadError(null);
    const p = new URLSearchParams();
    if (filterStatus !== "all") p.set("status", filterStatus);
    const s = q !== undefined ? q : search;
    if (s.trim()) p.set("search", s.trim());
    const params = p.toString() ? `?${p}` : "";
    const res = await fetch(`/api/inventory${params}`);
    const data = await res.json();
    if (!res.ok) setLoadError(data.error ?? "Failed to load");
    setItems(data.items ?? []);
    setLoading(false);
  }, [filterStatus]);

  const loadSilver = async () => {
    setSilverLoading(true);
    const res = await fetch("/api/inventory/silver-value");
    const data = await res.json();
    setSilver(data);
    setSilverLoading(false);
  };

  useEffect(() => { load(); loadSilver(); fetchSettings(); }, [load, fetchSettings]);
  // Re-fetch when search changes (debounced)
  useEffect(() => {
    const t = setTimeout(() => load(search), 350);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const toggleColor = (color: string) => {
    setForm((f) => ({
      ...f,
      colors: f.colors.includes(color) ? f.colors.filter((c) => c !== color) : [...f.colors, color],
    }));
  };

  const handlePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    const fd = new FormData();
    fd.append("file", file);
    const uploadRes = await fetch("/api/inventory/upload", { method: "POST", body: fd });
    const uploadData = await uploadRes.json();
    setPhotoUrl(uploadData.url ?? null);
    setUploading(false);

    // AI analysis in parallel
    setAnalyzing(true);
    setAiHints([]);
    try {
      const aiForm = new FormData();
      aiForm.append("file", file);
      const aiRes = await fetch("/api/inventory/analyze-photo", { method: "POST", body: aiForm });
      const ai = await aiRes.json();
      const hints: string[] = [];

      if (ai.name && !form.name) { setForm((f) => ({ ...f, name: ai.name })); hints.push(`Name: ${ai.name}`); }
      if (ai.weightG && !form.weightG) { setForm((f) => ({ ...f, weightG: String(ai.weightG) })); hints.push(`Weight: ${ai.weightG}g`); }
      if (ai.category) { setForm((f) => ({ ...f, category: ai.category })); hints.push(`Category: ${ai.category}`); }
      if (ai.material) setForm((f) => ({ ...f, material: ai.material }));
      if (ai.sku && !form.sku) { setForm((f) => ({ ...f, sku: ai.sku })); hints.push(`SKU: ${ai.sku}`); }
      if (ai.priceEGP && !form.priceEGP) { setForm((f) => ({ ...f, priceEGP: String(ai.priceEGP) })); hints.push(`Price: ${ai.priceEGP} EGP`); }
      if (Array.isArray(ai.colors) && ai.colors.length > 0) {
        setForm((f) => ({ ...f, colors: ai.colors }));
        hints.push(`Colors: ${ai.colors.join(", ")}`);
      }
      setAiHints(hints);
    } catch { /* ignore */ }
    setAnalyzing(false);
  };

  const lookupShopify = (query: string, field: "name" | "sku") => {
    if (suggTimeoutRef.current) clearTimeout(suggTimeoutRef.current);
    if (query.length < 2) { setShopifySuggestions([]); setShowSuggestions(false); return; }
    suggTimeoutRef.current = setTimeout(async () => {
      const param = field === "sku" ? `sku=${encodeURIComponent(query)}` : `name=${encodeURIComponent(query)}`;
      const res = await fetch(`/api/shopify/product-price?${param}`);
      const data = await res.json();
      const products = data.products ?? [];
      setShopifySuggestions(products);
      setShowSuggestions(products.length > 0);
    }, 300);
  };

  const applyShopifyMatch = (p: { title: string; priceMin: number }, rename: boolean) => {
    setForm((f) => ({ ...f, priceEGP: String(p.priceMin), ...(rename ? { name: p.title } : {}) }));
    setShopifySuggestions([]); setShowSuggestions(false);
  };

  const bulkSyncPrices = async (rename: boolean) => {
    setSyncing(true); setSyncResult(null);
    const res = await fetch("/api/inventory/sync-prices", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rename }),
    });
    const data = await res.json();
    setSyncResult(`Matched ${data.matched}/${data.total} items (${data.skuMatches} by SKU, ${data.nameMatches} by name). ${data.unmatched} unmatched.`);
    setSyncing(false); load(); loadSilver();
    setTimeout(() => setSyncResult(null), 8000);
  };

  const openAdd = () => {
    setEditItem(null); setForm({ ...emptyForm }); setPhotoUrl(null); setAiHints([]);
    setShopifySuggestions([]); setShowSuggestions(false);
    setAddMode("existing"); setSelectedProduct(null); setSelectedColorCode(""); setSelectedSize("");
    setSelectedBaseName(""); setSelectedOpt1(""); setSelectedOpt2("");
    weightManuallyEditedRef.current = false;
    fetchSkuMeta();
    setShowAdd(true);
  };

  const openEdit = (item: Item) => {
    setEditItem(item);
    setForm({
      name: item.name, sku: item.sku ?? "", category: item.category, material: item.material,
      weightG: String(item.weightG), colors: item.colors ?? [], size: item.size ?? "",
      quantity: String(item.quantity),
      metalCostEGP: item.metalCostEGP != null ? String(item.metalCostEGP) : "",
      platingCostEGP: item.platingCostEGP != null ? String(item.platingCostEGP) : "",
      stoneCostEGP: item.stoneCostEGP != null ? String(item.stoneCostEGP) : "",
      manufacturingCostEGP: item.manufacturingCostEGP != null ? String(item.manufacturingCostEGP) : "",
      transportationCostEGP: item.transportationCostEGP != null ? String(item.transportationCostEGP) : "",
      packagingCostEGP: item.packagingCostEGP != null ? String(item.packagingCostEGP) : "",
      priceEGP: item.priceEGP != null ? String(item.priceEGP) : "",
      orderNo: item.orderNo ?? "", notes: item.notes ?? "",
    });
    setPhotoUrl(item.photoUrl); setAiHints([]); setShopifySuggestions([]); setShowSuggestions(false); setShowAdd(true);
  };

  // Auto-generate SKU when smart-add fields change
  useEffect(() => {
    if (editItem) return;
    if (addMode === "existing" && selectedBaseName) {
      const group = shopifyGroups.get(selectedBaseName);
      if (group) {
        const matched = group.options.find((o) =>
          (!selectedOpt1 || o.opt1 === selectedOpt1) && (!selectedOpt2 || o.opt2 === selectedOpt2)
        ) ?? group.options[0] ?? null;
        setForm((f) => ({
          ...f,
          name: selectedBaseName,
          sku: matched?.sku ?? f.sku,
          priceEGP: matched?.price ? String(matched.price) : f.priceEGP,
          // Only use Shopify weight if user hasn't manually edited the field
          weightG: (!weightManuallyEditedRef.current && matched?.weightG) ? String(matched.weightG) : f.weightG,
        }));
        // Auto-fill photo from Shopify product if none uploaded yet
        setPhotoUrl((prev) => prev ?? group.imageUrl ?? null);
      }
      return;
    }
    if (addMode === "new-color" && selectedProduct) {
      const baseNum = (selectedProduct.sku ?? "").split("-")[0]; // e.g. "R00001"
      let sku = baseNum;
      if (selectedColorCode) sku += `-${selectedColorCode}`;
      if (selectedSize) sku += `-${selectedSize}`;
      const colorLabel = COLOR_CODES.find((c) => c.code === selectedColorCode)?.display ?? "";
      setForm((f) => ({
        ...f,
        name: selectedProduct.name + (colorLabel ? ` (${colorLabel})` : ""),
        sku,
        size: selectedSize,
        colors: colorLabel ? [colorLabel] : [],
      }));
      return;
    }
    if (addMode === "new") {
      const prefix = CAT_PREFIX[form.category] ?? "O";
      const num = skuMeta?.nextNumbers[prefix] ?? 1;
      let sku = `${prefix}${String(num).padStart(5, "0")}`;
      if (selectedColorCode) sku += `-${selectedColorCode}`;
      if (selectedSize) sku += `-${selectedSize}`;
      const colorLabel = COLOR_CODES.find((c) => c.code === selectedColorCode)?.display ?? "";
      setForm((f) => ({ ...f, sku, size: selectedSize, colors: colorLabel ? [colorLabel] : [] }));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addMode, selectedProduct, selectedColorCode, selectedSize, form.category, skuMeta, editItem, selectedBaseName, selectedOpt1, selectedOpt2]);

  // Auto-calculate cost fields from settings + live silver price when weight changes (add mode only)
  useEffect(() => {
    if (editItem) return;
    const platingCost = costSettings.plating[form.category] ?? 0;
    const packagingCost = costSettings.packaging.fixed;
    const transportationCost = costSettings.transportation.fixed;

    const w = parseFloat(form.weightG);
    // Real Egyptian 925 price (already includes the local premium — no markup)
    const egypt925 = silver?.egypt?.perGram925;
    if (w > 0 && egypt925) {
      const metalCost = Math.round(w * egypt925);
      const mfgCost = costSettings.manufacturing.mode === "percentage"
        ? Math.round(metalCost * costSettings.manufacturing.pct / 100)
        : Math.round(w * costSettings.manufacturing.perGram);
      setForm((f) => ({
        ...f,
        metalCostEGP: String(metalCost),
        manufacturingCostEGP: String(mfgCost),
        platingCostEGP: String(platingCost),
        packagingCostEGP: String(packagingCost),
        transportationCostEGP: String(transportationCost),
      }));
      return;
    }
    if (!w || w <= 0 || !silver?.spot) {
      // Plating/packaging/transportation don't need silver — always apply from settings
      setForm((f) => ({
        ...f,
        platingCostEGP: String(platingCost),
        packagingCostEGP: String(packagingCost),
        transportationCostEGP: String(transportationCost),
      }));
      return;
    }

    const egpRate = silver.usdEgpRate ?? costSettings.usdEgpRate;
    const silverPerGramEGP = silver.spot.pricePerGramUSD * egpRate;
    const metalCost = Math.round(w * 0.925 * silverPerGramEGP * (1 + costSettings.metal.markupPct / 100));
    const mfgCost = costSettings.manufacturing.mode === "percentage"
      ? Math.round(metalCost * costSettings.manufacturing.pct / 100)
      : Math.round(w * costSettings.manufacturing.perGram);

    setForm((f) => ({
      ...f,
      metalCostEGP: String(metalCost),
      manufacturingCostEGP: String(mfgCost),
      platingCostEGP: String(platingCost),
      packagingCostEGP: String(packagingCost),
      transportationCostEGP: String(transportationCost),
    }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.weightG, form.category, costSettings, silver, editItem]);

  // Auto-fill stone cost from avg of existing items with same base SKU
  useEffect(() => {
    if (editItem || !form.sku) return;
    const baseSku = form.sku.match(/^([A-Z]\d{5})/)?.[1];
    if (!baseSku) return;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/inventory/avg-stone-cost?sku=${baseSku}`);
        const data = await res.json();
        if (data.avg > 0) setForm((f) => ({ ...f, stoneCostEGP: String(data.avg) }));
      } catch { /* ignore */ }
    }, 600);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.sku, editItem]);

  async function handleExport() {
    setExportLoading(true);
    try {
      const res = await fetch("/api/inventory/export");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `RBJewelry-Inventory-${new Date().toISOString().split("T")[0]}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch { /* ignore */ }
    finally { setExportLoading(false); }
  }

  const save = async () => {
    if (!form.name || !form.weightG) return;
    setSaving(true);
    const totalCost = [form.metalCostEGP, form.platingCostEGP, form.stoneCostEGP, form.manufacturingCostEGP, form.transportationCostEGP, form.packagingCostEGP]
      .reduce((s, v) => s + (parseFloat(v) || 0), 0);

    // Auto-fetch photo from Shopify product cache by SKU if none provided
    let resolvedPhotoUrl = photoUrl;
    if (!resolvedPhotoUrl && form.sku && skuMeta?.shopifyProducts) {
      const baseSku = form.sku.split("-")[0];
      const matchedProduct = skuMeta.shopifyProducts.find((p) =>
        p.variants.some((v) => v.sku && (v.sku === form.sku || v.sku.startsWith(baseSku + "-") || v.sku === baseSku))
      );
      if (matchedProduct?.imageUrl) resolvedPhotoUrl = matchedProduct.imageUrl;
    }

    const body = { ...form, photoUrl: resolvedPhotoUrl, costEGP: totalCost > 0 ? String(totalCost) : "" };
    if (editItem) {
      await fetch(`/api/inventory/${editItem.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
    } else {
      await fetch("/api/inventory", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
    }
    setSaving(false); setShowAdd(false); load(); loadSilver();
  };

  const changeStatus = async (id: string, status: string) => {
    await fetch(`/api/inventory/${id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }),
    });
    load(); loadSilver();
  };

  const deleteItem = async (id: string) => {
    if (!confirm("Delete this item?")) return;
    await fetch(`/api/inventory/${id}`, { method: "DELETE" });
    load(); loadSilver();
  };

  // Import
  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportFile(file); setImportDone(null);
    const fd = new FormData();
    fd.append("file", file); fd.append("preview", "true");
    const res = await fetch("/api/inventory/import", { method: "POST", body: fd });
    const data = await res.json();
    setImportPreview(data.rows ?? []); setImportTotal(data.total ?? 0);
  };

  const runImport = async () => {
    if (!importFile) return;
    setImporting(true);
    const fd = new FormData(); fd.append("file", importFile);
    const res = await fetch("/api/inventory/import", { method: "POST", body: fd });
    const data = await res.json();
    setImportDone(data.imported ?? 0); setImporting(false);
    setImportFile(null); setImportPreview(null);
    load(); loadSilver();
  };

  return (
    <div className="p-4 md:p-6 max-w-5xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-5 gap-3">
        <h1 className="text-lg font-semibold text-zinc-900">Inventory</h1>
        {/* Search bar */}
        <div className="relative flex-1 sm:max-w-xs">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name or SKU…"
            className="w-full border border-zinc-200 rounded-xl pl-8 pr-3 py-2 text-sm focus:outline-none focus:border-zinc-400"
          />
        </div>
        <div className="flex gap-2 flex-wrap">
          {/* View toggle */}
          <div className="flex border border-zinc-200 rounded-xl overflow-hidden">
            <button onClick={() => setView("grid")} className={`p-2 ${view === "grid" ? "bg-zinc-900 text-white" : "text-zinc-400 hover:bg-zinc-50"}`}><LayoutGrid size={14} /></button>
            <button onClick={() => setView("list")} className={`p-2 ${view === "list" ? "bg-zinc-900 text-white" : "text-zinc-400 hover:bg-zinc-50"}`}><List size={14} /></button>
          </div>
          <button
            disabled={syncing}
            onClick={() => bulkSyncPrices(false)}
            title="Match all inventory items to Shopify products by SKU or name and fill prices"
            className="flex items-center gap-1.5 border border-zinc-200 text-zinc-600 text-sm px-3 py-2 rounded-xl hover:bg-zinc-50 transition-colors disabled:opacity-40"
          >
            <RefreshCw size={14} className={syncing ? "animate-spin" : ""} /> Sync Prices
          </button>
          <button onClick={handleExport} disabled={exportLoading}
            className="flex items-center gap-1.5 border border-zinc-200 text-zinc-600 text-sm px-3 py-2 rounded-xl hover:bg-zinc-50 transition-colors disabled:opacity-40">
            {exportLoading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Export
          </button>
          <button onClick={() => { setShowImport(true); setImportDone(null); setImportPreview(null); setImportFile(null); }}
            className="flex items-center gap-1.5 border border-zinc-200 text-zinc-600 text-sm px-3 py-2 rounded-xl hover:bg-zinc-50 transition-colors">
            <FileSpreadsheet size={14} /> Import
          </button>
          <button onClick={() => { setDraftSettings(costSettings); setShowSettings(true); }}
            title="Cost calculation settings"
            className="flex items-center gap-1.5 border border-zinc-200 text-zinc-600 text-sm px-3 py-2 rounded-xl hover:bg-zinc-50 transition-colors">
            <Settings size={14} />
          </button>
          <button onClick={() => router.push("/inventory/bulk-add")}
            className="flex items-center gap-1.5 border border-zinc-200 text-zinc-600 text-sm px-3 py-2 rounded-xl hover:bg-zinc-50 transition-colors">
            <Plus size={14} /> Bulk Add
          </button>
          <button onClick={openAdd}
            className="flex items-center gap-1.5 bg-zinc-900 text-white text-sm px-4 py-2 rounded-xl hover:bg-zinc-700 transition-colors">
            <Plus size={14} /> Add Item
          </button>
        </div>
      </div>

      {syncResult && (
        <div className="text-xs text-emerald-700 bg-emerald-50 rounded-xl px-4 py-2.5 border border-emerald-100 mb-3">{syncResult}</div>
      )}
      {/* Silver Dashboard */}
      <div className="bg-white border border-zinc-100 rounded-2xl p-4 mb-5">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <TrendingUp size={14} className="text-zinc-400" />
            <span className="text-xs font-medium text-zinc-700">925 Silver Stock Value</span>
          </div>
          <button onClick={loadSilver} disabled={silverLoading} className="text-zinc-400 hover:text-zinc-600 transition-colors">
            <RefreshCw size={13} className={silverLoading ? "animate-spin" : ""} />
          </button>
        </div>
        {silver ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <p className="text-[10px] text-zinc-400 uppercase tracking-wide">Total Weight</p>
              <p className="text-base font-semibold text-zinc-900">{silver.totalWeightG.toLocaleString()}g</p>
              <p className="text-[10px] text-zinc-400">{silver.pureSilverG.toLocaleString()}g pure (92.5%) · {silver.totalItems} items</p>
            </div>
            <div>
              <p className="text-[10px] text-zinc-400 uppercase tracking-wide">Metal Cost/g</p>
              {silver.spot ? (
                <>
                  <p className="text-base font-semibold text-zinc-900">
                    {Math.round(silver.spot.pricePerGramUSD * 0.925 * (silver.usdEgpRate ?? costSettings.usdEgpRate))} EGP
                  </p>
                  <p className="text-[10px] text-zinc-400">per gram (925 silver){!silver.usdEgpRate && " (est.)"}</p>
                </>
              ) : (
                <p className="text-xs text-zinc-400 mt-1">Price unavailable</p>
              )}
            </div>
            <div>
              <p className="text-[10px] text-zinc-400 uppercase tracking-wide">Metal Value (EGP)</p>
              {silver.spot ? (
                <>
                  <p className="text-base font-semibold text-zinc-900">
                    {Math.round(silver.spot.silverValueUSD * (silver.usdEgpRate ?? costSettings.usdEgpRate) * (1 + costSettings.metal.markupPct / 100)).toLocaleString()} EGP
                  </p>
                  <p className="text-[10px] text-zinc-400">
                    total stock at current prices + markup{!silver.usdEgpRate && " (est.)"}
                  </p>
                </>
              ) : (
                <p className="text-xs text-zinc-400 mt-1">Price unavailable</p>
              )}
            </div>
            <div>
              <p className="text-[10px] text-zinc-400 uppercase tracking-wide">Listing Value (EGP)</p>
              <p className="text-base font-semibold text-zinc-900">{silver.totalListingValueEGP.toLocaleString()} EGP</p>
              <p className="text-[10px] text-zinc-400">at selling prices</p>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-zinc-400 text-xs">
            <Loader2 size={12} className="animate-spin" /> Loading silver data…
          </div>
        )}
      </div>

      {/* Sold Summary */}
      {silver && (silver.soldItems > 0 || silver.soldTotalWeightG > 0) && (
        <div className="bg-white border border-zinc-100 rounded-2xl p-4 mb-5">
          <div className="flex items-center gap-2 mb-3">
            <ShoppingBag size={14} className="text-zinc-400" />
            <span className="text-xs font-medium text-zinc-700">Sold Items Summary</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <p className="text-[10px] text-zinc-400 uppercase tracking-wide">Items Sold</p>
              <p className="text-base font-semibold text-zinc-900">{silver.soldItems.toLocaleString()}</p>
              <p className="text-[10px] text-zinc-400">pieces</p>
            </div>
            <div>
              <p className="text-[10px] text-zinc-400 uppercase tracking-wide">Total Weight</p>
              <p className="text-base font-semibold text-zinc-900">{silver.soldTotalWeightG.toLocaleString()}g</p>
              <p className="text-[10px] text-zinc-400">silver used</p>
            </div>
            <div>
              <p className="text-[10px] text-zinc-400 uppercase tracking-wide">Metal Cost (925)</p>
              {silver.soldMetalCostEGP != null ? (
                <>
                  <p className="text-base font-semibold text-zinc-900">{silver.soldMetalCostEGP.toLocaleString()} EGP</p>
                  <p className="text-[10px] text-zinc-400">weight × 92.5% × spot{silver.usdEgpRate ? ` × ${silver.usdEgpRate.toFixed(0)}` : ""}</p>
                </>
              ) : (
                <>
                  <p className="text-base font-semibold text-zinc-900">{silver.soldTotalCostEGP.toLocaleString()} EGP</p>
                  <p className="text-[10px] text-zinc-400">recorded cost (spot unavailable)</p>
                </>
              )}
            </div>
            <div>
              <p className="text-[10px] text-zinc-400 uppercase tracking-wide">Total Revenue</p>
              <p className="text-base font-semibold text-emerald-700">{silver.soldTotalPriceEGP.toLocaleString()} EGP</p>
              <p className="text-[10px] text-zinc-400">total selling price</p>
            </div>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="flex gap-1.5 mb-5 flex-wrap">
        {["all", ...STATUSES].map((s) => (
          <button key={s} onClick={() => setFilterStatus(s)}
            className={`text-xs px-3 py-1.5 rounded-lg transition-colors ${filterStatus === s ? "bg-zinc-900 text-white" : "text-zinc-500 hover:bg-zinc-100"}`}>
            {s === "all" ? "All" : STATUS_LABELS[s]}
          </button>
        ))}
      </div>

      {/* Items */}
      {loading ? (
        <div className="flex items-center justify-center h-40"><Loader2 size={18} className="text-zinc-300 animate-spin" /></div>
      ) : loadError ? (
        <div className="text-center py-20 text-red-400 text-sm">{loadError}</div>
      ) : items.length === 0 ? (
        <div className="text-center py-20 text-zinc-400 text-sm">No items yet.</div>
      ) : view === "grid" ? (
        /* Grid view */
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {items.map((item) => (
            <div key={item.id} className="bg-white border border-zinc-100 rounded-2xl overflow-hidden group">
              <div className="aspect-square bg-zinc-50 relative overflow-hidden">
                {item.photoUrl ? (
                  <img src={item.photoUrl} alt={item.name} className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center"><Package size={28} className="text-zinc-200" /></div>
                )}
                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                  <button onClick={() => openEdit(item)} className="p-1.5 bg-white rounded-lg"><Edit2 size={13} className="text-zinc-700" /></button>
                  <button onClick={() => openEdit(item)} title="Add photo" className="p-1.5 bg-white rounded-lg"><Camera size={13} className="text-zinc-500" /></button>
                  <button onClick={() => deleteItem(item.id)} className="p-1.5 bg-white rounded-lg"><Trash2 size={13} className="text-red-500" /></button>
                </div>
                {item.orderNo && (
                  <div className="absolute top-2 left-2 bg-amber-500 text-white text-[9px] font-medium px-1.5 py-0.5 rounded-full flex items-center gap-0.5">
                    <ShoppingBag size={8} /> #{item.orderNo}
                  </div>
                )}
              </div>
              <div className="p-3">
                <div className="flex items-start justify-between gap-1">
                  <p className="text-xs font-medium text-zinc-900 truncate">{item.name}</p>
                  {sizeFromItem(item) && (
                    <span className="text-[9px] font-semibold text-zinc-600 bg-zinc-100 px-1.5 py-0.5 rounded-full shrink-0">
                      {sizeFromItem(item)}
                    </span>
                  )}
                </div>
                {item.sku && <p className="text-[10px] text-zinc-400 font-mono">{item.sku}</p>}
                <div className="flex items-center gap-1 mt-1 flex-wrap">
                  <Scale size={10} className="text-zinc-300" />
                  <span className="text-[10px] text-zinc-400">{item.weightG}g</span>
                  <span className="text-[10px] text-zinc-300">·</span>
                  <Tag size={10} className="text-zinc-300" />
                  <span className="text-[10px] text-zinc-400">{item.category}</span>
                  {item.colors?.length > 0 && <span className="text-[10px] text-zinc-400">· {item.colors.join(", ")}</span>}
                </div>
                {item.priceEGP && <p className="text-xs font-semibold text-zinc-900 mt-1">{item.priceEGP.toLocaleString()} EGP</p>}
                <div className="mt-2">
                  <select value={item.status} onChange={(e) => changeStatus(item.id, e.target.value)}
                    className={`text-[10px] px-2 py-0.5 rounded-full border-0 font-medium cursor-pointer ${STATUS_COLORS[item.status]}`}>
                    {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
                  </select>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* List view */
        <div className="bg-white border border-zinc-100 rounded-2xl overflow-hidden overflow-x-auto">
          <table className="w-full text-xs min-w-[700px]">
            <thead className="bg-zinc-50 border-b border-zinc-100">
              <tr>
                <th className="text-left px-4 py-3 text-zinc-500 font-medium w-12">Photo</th>
                <th className="text-left px-3 py-3 text-zinc-500 font-medium">SKU</th>
                <th className="text-left px-3 py-3 text-zinc-500 font-medium">Name</th>
                <th className="text-left px-3 py-3 text-zinc-500 font-medium">Color</th>
                <th className="text-left px-3 py-3 text-zinc-500 font-medium">Weight</th>
                <th className="text-left px-3 py-3 text-zinc-500 font-medium">Cost</th>
                <th className="text-left px-3 py-3 text-zinc-500 font-medium">Price</th>
                <th className="text-left px-3 py-3 text-zinc-500 font-medium">Order</th>
                <th className="text-left px-3 py-3 text-zinc-500 font-medium">Status</th>
                <th className="px-3 py-3 w-16"></th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, i) => (
                <tr key={item.id} onClick={() => router.push(`/inventory/${item.id}`)} className={`border-t border-zinc-50 hover:bg-zinc-50/50 cursor-pointer ${i % 2 === 0 ? "" : "bg-zinc-50/30"}`}>
                  <td className="px-4 py-2">
                    {item.photoUrl ? (
                      <img src={item.photoUrl} alt={item.name} className="w-9 h-9 rounded-lg object-cover" />
                    ) : (
                      <div className="w-9 h-9 rounded-lg bg-zinc-100 flex items-center justify-center">
                        <Package size={14} className="text-zinc-300" />
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 font-mono text-zinc-500 whitespace-nowrap">{item.sku ?? "—"}</td>
                  <td className="px-3 py-2 font-medium text-zinc-900 max-w-[160px]">
                    <div className="flex items-center gap-1.5">
                      <p className="truncate">{item.name}</p>
                      {sizeFromItem(item) && (
                        <span className="text-[9px] font-semibold text-zinc-600 bg-zinc-100 px-1.5 py-0.5 rounded-full shrink-0">
                          {sizeFromItem(item)}
                        </span>
                      )}
                    </div>
                    <p className="text-[10px] text-zinc-400 font-normal">{item.category}</p>
                  </td>
                  <td className="px-3 py-2 text-zinc-500">{item.colors?.length > 0 ? item.colors.join(", ") : "Main"}</td>
                  <td className="px-3 py-2 text-zinc-500 whitespace-nowrap">{item.weightG}g</td>
                  <td className="px-3 py-2 text-zinc-500">{item.costEGP ? `${item.costEGP.toLocaleString()}` : "—"}</td>
                  <td className="px-3 py-2 font-medium text-zinc-900">{item.priceEGP ? `${item.priceEGP.toLocaleString()}` : "—"}</td>
                  <td className="px-3 py-2 text-zinc-500">
                    {item.orderNo ? (
                      <span className="flex items-center gap-1 text-amber-600">
                        <ShoppingBag size={10} />#{item.orderNo}
                      </span>
                    ) : "—"}
                  </td>
                  <td className="px-3 py-2">
                    <select value={item.status} onClick={e => e.stopPropagation()} onChange={(e) => { e.stopPropagation(); changeStatus(item.id, e.target.value); }}
                      className={`text-[10px] px-2 py-0.5 rounded-full border-0 font-medium cursor-pointer ${STATUS_COLORS[item.status]}`}>
                      {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex gap-1">
                      <button onClick={e => { e.stopPropagation(); openEdit(item); }} className="p-1 text-zinc-400 hover:text-zinc-700"><Edit2 size={13} /></button>
                      <button onClick={e => { e.stopPropagation(); deleteItem(item.id); }} className="p-1 text-zinc-400 hover:text-red-500"><Trash2 size={13} /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Import Modal */}
      {showImport && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-lg">
            <div className="flex items-center justify-between p-5 border-b border-zinc-100">
              <h2 className="text-sm font-semibold">Import Inventory Sheet</h2>
              <button onClick={() => setShowImport(false)}><X size={16} className="text-zinc-400" /></button>
            </div>
            <div className="p-5 space-y-4">
              {importDone !== null ? (
                <div className="text-center py-6">
                  <CheckCircle size={36} className="text-emerald-500 mx-auto mb-3" />
                  <p className="text-sm font-medium">{importDone} items imported</p>
                  <button onClick={() => setShowImport(false)} className="mt-4 text-xs text-zinc-400 underline">Close</button>
                </div>
              ) : (
                <>
                  <div className="text-xs text-zinc-500 bg-zinc-50 rounded-xl p-3 space-y-1">
                    <p className="font-medium text-zinc-700">Columns accepted:</p>
                    <p>name, sku, category, material, weight (g), colors, quantity, cost (EGP), price (EGP), order no, notes</p>
                    <p className="text-zinc-400">Supports .xlsx, .xls, .csv — Arabic headers OK</p>
                  </div>
                  <input ref={importFileRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleImportFile} className="hidden" />
                  <button onClick={() => importFileRef.current?.click()}
                    className="w-full border-2 border-dashed border-zinc-200 rounded-xl py-6 flex flex-col items-center gap-2 text-zinc-400 hover:border-zinc-400 transition-colors">
                    <Upload size={20} />
                    <span className="text-xs">{importFile ? importFile.name : "Choose file"}</span>
                  </button>
                  {importPreview && importPreview.length > 0 && (
                    <div>
                      <p className="text-xs text-zinc-500 mb-2">Preview — {importTotal} rows:</p>
                      <div className="overflow-x-auto rounded-xl border border-zinc-100">
                        <table className="text-xs w-full">
                          <thead className="bg-zinc-50">
                            <tr>{["Name", "SKU", "Weight", "Qty", "Price"].map((h) => (
                              <th key={h} className="text-left px-3 py-2 text-zinc-500 font-medium">{h}</th>
                            ))}</tr>
                          </thead>
                          <tbody>
                            {importPreview.map((r, i) => (
                              <tr key={i} className="border-t border-zinc-50">
                                <td className="px-3 py-2 text-zinc-900 max-w-[100px] truncate">{String(r.name ?? "")}</td>
                                <td className="px-3 py-2 text-zinc-400 font-mono">{String(r.sku ?? "—")}</td>
                                <td className="px-3 py-2 text-zinc-500">{r.weightG != null ? `${r.weightG}g` : "—"}</td>
                                <td className="px-3 py-2 text-zinc-500">{String(r.quantity ?? "")}</td>
                                <td className="px-3 py-2 text-zinc-500">{r.priceEGP ? `${r.priceEGP} EGP` : "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {importTotal > 10 && <p className="text-[10px] text-zinc-400 mt-1">…and {importTotal - 10} more</p>}
                      <button onClick={runImport} disabled={importing}
                        className="mt-3 w-full bg-zinc-900 text-white rounded-xl py-2.5 text-sm font-medium hover:bg-zinc-700 disabled:opacity-40 flex items-center justify-center gap-2">
                        {importing ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle size={14} />}
                        {importing ? "Importing…" : `Import all ${importTotal} items`}
                      </button>
                    </div>
                  )}
                  {importPreview?.length === 0 && (
                    <div className="flex items-center gap-2 text-amber-600 text-xs bg-amber-50 rounded-xl p-3">
                      <AlertCircle size={14} /> No valid rows. Make sure file has name and weight columns.
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Settings Modal */}
      {showSettings && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between p-5 border-b border-zinc-100">
              <div className="flex items-center gap-2">
                <Settings size={14} className="text-zinc-400" />
                <h2 className="text-sm font-semibold">Cost Calculation Settings</h2>
              </div>
              <button onClick={() => setShowSettings(false)}><X size={16} className="text-zinc-400" /></button>
            </div>
            <div className="p-5 space-y-5">

              {/* USD/EGP Rate */}
              <div>
                <p className="text-xs font-semibold text-zinc-700 mb-1">USD → EGP Rate</p>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-zinc-500 w-28 shrink-0">Fallback rate</span>
                  <input type="number" min="1" step="1"
                    value={draftSettings.usdEgpRate}
                    onChange={(e) => setDraftSettings((s) => ({ ...s, usdEgpRate: parseFloat(e.target.value) || 50 }))}
                    className="flex-1 border border-zinc-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-zinc-400" />
                  <span className="text-xs text-zinc-400">EGP</span>
                </div>
                <p className="text-[10px] text-zinc-400 mt-1">
                  {silver?.usdEgpRate
                    ? <>Live rate: {silver.usdEgpRate.toFixed(1)} EGP/USD (used automatically)</>
                    : <>Live rate unavailable — fallback rate above will be used</>}
                </p>
              </div>

              {/* Metal */}
              <div>
                <p className="text-xs font-semibold text-zinc-700 mb-1">Metal (925 Silver)</p>
                <p className="text-[10px] text-zinc-400 mb-2">
                  cost = weight × 92.5% × spot price/g × USD/EGP rate × (1 + markup%)
                </p>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-zinc-500 w-28 shrink-0">Markup %</span>
                  <input type="number" min="0" step="1"
                    value={draftSettings.metal.markupPct}
                    onChange={(e) => setDraftSettings((s) => ({ ...s, metal: { markupPct: parseFloat(e.target.value) || 0 } }))}
                    className="flex-1 border border-zinc-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-zinc-400" />
                  <span className="text-xs text-zinc-400">%</span>
                </div>
                {silver?.spot && (
                  <p className="text-[10px] text-zinc-400 mt-1">
                    Live: ${silver.spot.pricePerGramUSD}/g × {(silver.usdEgpRate ?? draftSettings.usdEgpRate).toFixed(0)} EGP/USD
                    = {Math.round(silver.spot.pricePerGramUSD * (silver.usdEgpRate ?? draftSettings.usdEgpRate) * (1 + draftSettings.metal.markupPct / 100))} EGP/g effective
                  </p>
                )}
              </div>

              {/* Manufacturing */}
              <div>
                <p className="text-xs font-semibold text-zinc-700 mb-2">Manufacturing</p>
                <div className="flex gap-2 mb-2">
                  <button type="button"
                    onClick={() => setDraftSettings((s) => ({ ...s, manufacturing: { ...s.manufacturing, mode: "percentage" } }))}
                    className={`flex-1 text-xs py-1.5 rounded-xl border transition-colors ${draftSettings.manufacturing.mode === "percentage" ? "bg-zinc-900 text-white border-zinc-900" : "border-zinc-200 text-zinc-500"}`}>
                    % of Metal
                  </button>
                  <button type="button"
                    onClick={() => setDraftSettings((s) => ({ ...s, manufacturing: { ...s.manufacturing, mode: "per_gram" } }))}
                    className={`flex-1 text-xs py-1.5 rounded-xl border transition-colors ${draftSettings.manufacturing.mode === "per_gram" ? "bg-zinc-900 text-white border-zinc-900" : "border-zinc-200 text-zinc-500"}`}>
                    Fixed per gram
                  </button>
                </div>
                {draftSettings.manufacturing.mode === "percentage" ? (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-zinc-500 w-28 shrink-0">Percentage</span>
                    <input type="number" min="0" step="1"
                      value={draftSettings.manufacturing.pct}
                      onChange={(e) => setDraftSettings((s) => ({ ...s, manufacturing: { ...s.manufacturing, pct: parseFloat(e.target.value) || 0 } }))}
                      className="flex-1 border border-zinc-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-zinc-400" />
                    <span className="text-xs text-zinc-400">% of metal</span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-zinc-500 w-28 shrink-0">Per gram</span>
                    <input type="number" min="0" step="0.5"
                      value={draftSettings.manufacturing.perGram}
                      onChange={(e) => setDraftSettings((s) => ({ ...s, manufacturing: { ...s.manufacturing, perGram: parseFloat(e.target.value) || 0 } }))}
                      className="flex-1 border border-zinc-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-zinc-400" />
                    <span className="text-xs text-zinc-400">EGP/g</span>
                  </div>
                )}
              </div>

              {/* Plating */}
              <div>
                <p className="text-xs font-semibold text-zinc-700 mb-2">Plating (by product type)</p>
                <div className="space-y-1.5">
                  {CATEGORIES.map((cat) => (
                    <div key={cat} className="flex items-center gap-2">
                      <span className="text-xs text-zinc-500 w-28 shrink-0">{cat}</span>
                      <input type="number" min="0" step="1"
                        value={draftSettings.plating[cat] ?? 0}
                        onChange={(e) => setDraftSettings((s) => ({ ...s, plating: { ...s.plating, [cat]: parseFloat(e.target.value) || 0 } }))}
                        className="flex-1 border border-zinc-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-zinc-400" />
                      <span className="text-xs text-zinc-400">EGP</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Packaging */}
              <div>
                <p className="text-xs font-semibold text-zinc-700 mb-2">Packaging</p>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-zinc-500 w-28 shrink-0">Fixed per item</span>
                  <input type="number" min="0" step="1"
                    value={draftSettings.packaging.fixed}
                    onChange={(e) => setDraftSettings((s) => ({ ...s, packaging: { fixed: parseFloat(e.target.value) || 0 } }))}
                    className="flex-1 border border-zinc-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-zinc-400" />
                  <span className="text-xs text-zinc-400">EGP</span>
                </div>
              </div>

              {/* Transportation */}
              <div>
                <p className="text-xs font-semibold text-zinc-700 mb-2">Transportation</p>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-zinc-500 w-28 shrink-0">Fixed per item</span>
                  <input type="number" min="0" step="1"
                    value={draftSettings.transportation.fixed}
                    onChange={(e) => setDraftSettings((s) => ({ ...s, transportation: { fixed: parseFloat(e.target.value) || 0 } }))}
                    className="flex-1 border border-zinc-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-zinc-400" />
                  <span className="text-xs text-zinc-400">EGP</span>
                </div>
              </div>

              {/* Stone */}
              <div className="bg-zinc-50 rounded-xl p-3">
                <p className="text-xs font-semibold text-zinc-700 mb-1">Stone</p>
                <p className="text-[10px] text-zinc-400">
                  Auto-filled from the average stone cost of existing items with the same base SKU.
                  No manual setting needed.
                </p>
              </div>

              <button
                disabled={settingsSaving}
                onClick={async () => {
                  setSettingsSaving(true);
                  await fetch("/api/inventory/settings", {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(draftSettings),
                  });
                  // Re-fetch from DB to get a fresh object reference so auto-fill
                  // effect always re-runs with the confirmed saved values
                  await fetchSettings();
                  setSettingsSaving(false);
                  setShowSettings(false);
                }}
                className="w-full bg-zinc-900 text-white rounded-xl py-3 text-sm font-medium hover:bg-zinc-700 disabled:opacity-40 flex items-center justify-center gap-2">
                {settingsSaving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle size={14} />}
                {settingsSaving ? "Saving…" : "Save Settings"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add/Edit Modal */}
      {showAdd && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between p-5 border-b border-zinc-100">
              <h2 className="text-sm font-semibold">{editItem ? "Edit Item" : "Add Item"}</h2>
              <button onClick={() => setShowAdd(false)}><X size={16} className="text-zinc-400" /></button>
            </div>
            <div className="p-5 space-y-4">

              {/* Photo */}
              <div>
                <label className="text-xs font-medium text-zinc-600 block mb-2">
                  Photo {!editItem && <span className="text-zinc-400 font-normal">— AI reads name, SKU, weight, color & price</span>}
                </label>
                <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={handlePhoto} className="hidden" />
                {photoUrl ? (
                  <div className="relative">
                    <img src={photoUrl} alt="Item" className="w-full h-44 object-cover rounded-xl" />
                    <button onClick={() => { setPhotoUrl(null); setAiHints([]); }} className="absolute top-2 right-2 bg-white rounded-full p-1 shadow"><X size={12} /></button>
                    {analyzing && (
                      <div className="absolute inset-0 bg-black/30 rounded-xl flex items-center justify-center gap-2">
                        <Sparkles size={16} className="text-white animate-pulse" />
                        <span className="text-white text-xs font-medium">Analyzing…</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <button onClick={() => fileRef.current?.click()} disabled={uploading}
                    className="w-full h-32 border-2 border-dashed border-zinc-200 rounded-xl flex flex-col items-center justify-center gap-2 text-zinc-400 hover:border-zinc-400 transition-colors">
                    {uploading ? <Loader2 size={20} className="animate-spin" /> : (<><Camera size={20} /><span className="text-xs">Take photo — AI reads details</span></>)}
                  </button>
                )}
                {aiHints.length > 0 && (
                  <div className="mt-2 flex items-start gap-1.5 text-xs text-emerald-700 bg-emerald-50 rounded-xl px-3 py-2">
                    <Sparkles size={12} className="mt-0.5 shrink-0" />
                    <span>AI detected: {aiHints.join(" · ")}</span>
                  </div>
                )}
              </div>

              {/* ── SMART ADD (new items only) ── */}
              {!editItem && (
                <div className="space-y-3">
                  {/* Mode selector */}
                  <div>
                    <p className="text-xs font-medium text-zinc-600 mb-2">What are you adding?</p>
                    <div className="grid grid-cols-3 gap-1.5">
                      {([
                        { key: "existing", label: "Existing product" },
                        { key: "new-color", label: "New color variant" },
                        { key: "new", label: "Brand new item" },
                      ] as { key: AddMode; label: string }[]).map(({ key, label }) => (
                        <button key={key} type="button"
                          onClick={() => { setAddMode(key); setSelectedProduct(null); setSelectedColorCode(""); setSelectedSize(""); setSelectedBaseName(""); setSelectedOpt1(""); setSelectedOpt2(""); }}
                          className={`text-[11px] px-2 py-2 rounded-xl border transition-colors text-center leading-tight ${addMode === key ? "bg-zinc-900 text-white border-zinc-900" : "border-zinc-200 text-zinc-500 hover:border-zinc-400"}`}>
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Category */}
                  <div>
                    <label className="text-xs font-medium text-zinc-600 block mb-1">Category</label>
                    <select value={form.category}
                      onChange={(e) => { setForm((f) => ({ ...f, category: e.target.value })); setSelectedProduct(null); }}
                      className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-zinc-400">
                      {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                    </select>
                  </div>

                  {/* Existing product picker — grouped by base name, then real size/color chips */}
                  {addMode === "existing" && (() => {
                    const baseNames = Array.from(shopifyGroups.keys()).sort();
                    const currentGroup = selectedBaseName ? shopifyGroups.get(selectedBaseName) : null;
                    const opt1Vals = currentGroup
                      ? Array.from(new Set(currentGroup.options.map((o) => o.opt1).filter(Boolean))).sort((a, b) => (parseFloat(a) || 0) - (parseFloat(b) || 0) || a.localeCompare(b))
                      : [];
                    const opt2Vals = currentGroup
                      ? Array.from(new Set(currentGroup.options.map((o) => o.opt2).filter(Boolean))).sort()
                      : [];
                    const isNumSize = (vals: string[]) => vals.some((v) => /^\d+$/.test(v) || /^(OS|One Size|XS|S|M|L|XL)$/i.test(v));
                    return (
                      <div className="space-y-3">
                        <div>
                          <label className="text-xs font-medium text-zinc-600 block mb-1">Product</label>
                          <select
                            value={selectedBaseName}
                            onChange={(e) => { setSelectedBaseName(e.target.value); setSelectedOpt1(""); setSelectedOpt2(""); }}
                            className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-zinc-400">
                            <option value="">— select product —</option>
                            {baseNames.map((name) => (
                              <option key={name} value={name}>{name}</option>
                            ))}
                          </select>
                        </div>

                        {opt1Vals.length > 0 && (
                          <div>
                            <label className="text-xs font-medium text-zinc-600 block mb-2">
                              {isNumSize(opt1Vals) ? "Size" : "Option"}
                            </label>
                            <div className="flex flex-wrap gap-1.5">
                              {opt1Vals.map((v) => (
                                <button key={v} type="button"
                                  onClick={() => setSelectedOpt1(selectedOpt1 === v ? "" : v)}
                                  className={`text-xs px-3 py-1.5 rounded-xl border transition-colors ${selectedOpt1 === v ? "bg-zinc-900 text-white border-zinc-900" : "border-zinc-200 text-zinc-500 hover:border-zinc-400"}`}>
                                  {v}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {opt2Vals.length > 0 && (
                          <div>
                            <label className="text-xs font-medium text-zinc-600 block mb-2">Color</label>
                            <div className="flex flex-wrap gap-1.5">
                              {opt2Vals.map((v) => (
                                <button key={v} type="button"
                                  onClick={() => setSelectedOpt2(selectedOpt2 === v ? "" : v)}
                                  className={`text-xs px-3 py-1.5 rounded-xl border transition-colors ${selectedOpt2 === v ? "bg-zinc-900 text-white border-zinc-900" : "border-zinc-200 text-zinc-500 hover:border-zinc-400"}`}>
                                  {v}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* New-color: base product picker */}
                  {addMode === "new-color" && (
                    <div>
                      <label className="text-xs font-medium text-zinc-600 block mb-1">Base product</label>
                      <select
                        value={selectedProduct?.id ?? ""}
                        onChange={(e) => {
                          const list = skuMeta?.byCategory[form.category] ?? [];
                          setSelectedProduct(list.find((p) => p.id === e.target.value) ?? null);
                        }}
                        className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-zinc-400">
                        <option value="">— select base product —</option>
                        {(skuMeta?.byCategory[form.category] ?? []).map((p) => (
                          <option key={p.id} value={p.id}>{p.name} — {p.sku ?? "no SKU"}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Color picker (new-color + new) */}
                  {(addMode === "new-color" || addMode === "new") && (
                    <div>
                      <label className="text-xs font-medium text-zinc-600 block mb-2">Color</label>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button"
                          onClick={() => setSelectedColorCode("")}
                          className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${selectedColorCode === "" ? "bg-zinc-900 text-white border-zinc-900" : "border-zinc-200 text-zinc-400 hover:border-zinc-400"}`}>
                          None
                        </button>
                        {COLOR_CODES.map(({ code, label }) => (
                          <button key={code} type="button"
                            onClick={() => setSelectedColorCode(code)}
                            className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${selectedColorCode === code ? "bg-zinc-900 text-white border-zinc-900" : "border-zinc-200 text-zinc-500 hover:border-zinc-400"}`}>
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Size dropdown (ring / bracelet / anklet) — hidden in "existing" which shows Shopify size chips */}
                  {SIZE_CATS.includes(form.category) && addMode !== "existing" && (
                    <div>
                      <label className="text-xs font-medium text-zinc-600 block mb-1">Size</label>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button"
                          onClick={() => setSelectedSize("")}
                          className={`text-xs px-3 py-1.5 rounded-xl border transition-colors ${selectedSize === "" ? "bg-zinc-900 text-white border-zinc-900" : "border-zinc-200 text-zinc-400 hover:border-zinc-400"}`}>
                          No size
                        </button>
                        {RING_SIZES.map((s) => (
                          <button key={s} type="button"
                            onClick={() => setSelectedSize(s)}
                            className={`text-xs px-3 py-1.5 rounded-xl border transition-colors ${selectedSize === s ? "bg-zinc-900 text-white border-zinc-900" : "border-zinc-200 text-zinc-500 hover:border-zinc-400"}`}>
                            {s}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* New product: name field */}
                  {addMode === "new" && (
                    <div>
                      <label className="text-xs font-medium text-zinc-600 block mb-1">Item Name *</label>
                      <input type="text" value={form.name}
                        onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                        placeholder="e.g. Wave Ring"
                        className="w-full border border-zinc-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-zinc-400" />
                    </div>
                  )}

                  {/* Generated SKU preview */}
                  {form.sku && (
                    <div className="flex items-center gap-2 bg-zinc-50 rounded-xl px-3 py-2">
                      <Hash size={11} className="text-zinc-400 shrink-0" />
                      <span className="text-xs font-mono text-zinc-700 flex-1">{form.sku}</span>
                      <input type="text" value={form.sku}
                        onChange={(e) => setForm((f) => ({ ...f, sku: e.target.value }))}
                        className="text-xs font-mono text-zinc-700 bg-transparent border-0 outline-none w-28 text-right"
                        placeholder="edit SKU" />
                    </div>
                  )}

                  {/* Material */}
                  <div>
                    <label className="text-xs font-medium text-zinc-600 block mb-1">Material</label>
                    <select value={form.material} onChange={(e) => setForm((f) => ({ ...f, material: e.target.value }))}
                      className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-zinc-400">
                      {MATERIALS.map((m) => <option key={m}>{m}</option>)}
                    </select>
                  </div>
                </div>
              )}

              {/* ── EDIT MODE fields ── */}
              {editItem && (
                <div className="space-y-3">
                  <div className="relative">
                    <label className="text-xs font-medium text-zinc-600 block mb-1">Item Name *</label>
                    <input type="text" value={form.name}
                      onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
                      onChange={(e) => { setForm((f) => ({ ...f, name: e.target.value })); lookupShopify(e.target.value, "name"); }}
                      placeholder="Item name"
                      className="w-full border border-zinc-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-zinc-400" />
                    {showSuggestions && shopifySuggestions.length > 0 && (
                      <div className="absolute z-20 left-0 right-0 top-full mt-1 bg-white border border-zinc-200 rounded-xl shadow-lg overflow-hidden">
                        {shopifySuggestions.map((p) => (
                          <div key={p.id} className="flex items-center gap-2 px-3 py-2 hover:bg-zinc-50 border-b border-zinc-50 last:border-0">
                            {p.imageUrl ? <img src={p.imageUrl} alt={p.title} className="w-8 h-8 rounded-lg object-cover shrink-0" /> : <div className="w-8 h-8 rounded-lg bg-zinc-100 shrink-0" />}
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-medium text-zinc-900 truncate">{p.title}</p>
                              <p className="text-[10px] text-emerald-600">{p.priceMin.toLocaleString()} EGP</p>
                            </div>
                            <div className="flex gap-1 shrink-0">
                              <button type="button" onMouseDown={() => applyShopifyMatch(p, false)} className="text-[10px] px-2 py-1 bg-zinc-100 rounded-lg text-zinc-600 hover:bg-zinc-200">Price only</button>
                              <button type="button" onMouseDown={() => applyShopifyMatch(p, true)} className="text-[10px] px-2 py-1 bg-zinc-900 text-white rounded-lg hover:bg-zinc-700">Apply + rename</button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <label className="text-xs font-medium text-zinc-600 block mb-1"><Hash size={10} className="inline mr-0.5" />SKU / Code</label>
                    <input type="text" value={form.sku}
                      onChange={(e) => { setForm({ ...form, sku: e.target.value }); lookupShopify(e.target.value, "sku"); }}
                      placeholder="e.g. R00012-G-7"
                      className="w-full border border-zinc-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-zinc-400 font-mono" />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-medium text-zinc-600 block mb-1">Category *</label>
                      <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}
                        className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-zinc-400">
                        {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="text-xs font-medium text-zinc-600 block mb-1">Material</label>
                      <select value={form.material} onChange={(e) => setForm({ ...form, material: e.target.value })}
                        className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-zinc-400">
                        {MATERIALS.map((m) => <option key={m}>{m}</option>)}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {/* Colors — hidden in "existing" add mode which uses Shopify color chips instead */}
              {(editItem || addMode !== "existing") && (
                <div>
                  <label className="text-xs font-medium text-zinc-600 block mb-2">Colors</label>
                  <div className="flex flex-wrap gap-1.5">
                    {COLORS_LIST.map((color) => (
                      <button key={color} type="button" onClick={() => toggleColor(color)}
                        className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                          form.colors.includes(color)
                            ? "bg-zinc-900 text-white border-zinc-900"
                            : "border-zinc-200 text-zinc-500 hover:border-zinc-400"
                        }`}>
                        {color}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Weight + Qty (size already in smart section for add mode) */}
              <div className={`grid gap-3 ${editItem ? "grid-cols-3" : "grid-cols-2"}`}>
                <div>
                  <label className="text-xs font-medium text-zinc-600 block mb-1">Weight (g) *</label>
                  <input type="number" step="0.1" min="0" value={form.weightG}
                    onChange={(e) => { weightManuallyEditedRef.current = true; setForm({ ...form, weightG: e.target.value }); }} placeholder="e.g. 4.5"
                    className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-zinc-400" />
                </div>
                {editItem && (
                  <div>
                    <label className="text-xs font-medium text-zinc-600 block mb-1">Size</label>
                    <input value={form.size} onChange={(e) => setForm({ ...form, size: e.target.value })}
                      placeholder="e.g. 7, M, 16mm"
                      className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-zinc-400" />
                  </div>
                )}
                <div>
                  <label className="text-xs font-medium text-zinc-600 block mb-1">Quantity</label>
                  <input type="number" min="1" value={form.quantity}
                    onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                    className="w-full border border-zinc-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-zinc-400" />
                </div>
              </div>

              {/* Cost Breakdown */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-medium text-zinc-600">Cost Breakdown (EGP)</label>
                  {!editItem && silver?.spot && (
                    <span className="flex items-center gap-1 text-[10px] text-emerald-600">
                      <Zap size={10} /> auto-filled from settings
                    </span>
                  )}
                </div>
                <div className="space-y-1.5">
                  {([
                    { key: "metalCostEGP", label: "Metal (925)" },
                    { key: "platingCostEGP", label: "Plating" },
                    { key: "stoneCostEGP", label: "Stone" },
                    { key: "manufacturingCostEGP", label: "Manufacturing" },
                    { key: "transportationCostEGP", label: "Transportation" },
                    { key: "packagingCostEGP", label: "Packaging" },
                  ] as { key: keyof typeof form; label: string }[]).map(({ key, label }) => (
                    <div key={key} className="flex items-center gap-2">
                      <span className="text-xs text-zinc-500 w-28 shrink-0">{label}</span>
                      <input type="number" min="0" step="0.01"
                        value={form[key] as string}
                        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                        placeholder="0"
                        className="flex-1 border border-zinc-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-zinc-400" />
                    </div>
                  ))}
                  {(() => {
                    const total = [form.metalCostEGP, form.platingCostEGP, form.stoneCostEGP, form.manufacturingCostEGP, form.transportationCostEGP, form.packagingCostEGP]
                      .reduce((s, v) => s + (parseFloat(v) || 0), 0);
                    return total > 0 ? (
                      <div className="flex items-center justify-between pt-2 border-t border-zinc-100 mt-1">
                        <span className="text-xs font-medium text-zinc-600">Total Cost</span>
                        <span className="text-sm font-semibold text-zinc-900">{total.toLocaleString()} EGP</span>
                      </div>
                    ) : null;
                  })()}
                </div>
              </div>

              {/* Selling Price */}
              <div>
                <label className="text-xs font-medium text-zinc-600 block mb-1">Price (EGP)</label>
                <input type="number" min="0" value={form.priceEGP}
                  onChange={(e) => setForm({ ...form, priceEGP: e.target.value })} placeholder="Selling price"
                  className="w-full border border-zinc-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-zinc-400" />
              </div>

              {/* Order No */}
              <div>
                <label className="text-xs font-medium text-zinc-600 block mb-1">
                  <ShoppingBag size={10} className="inline mr-0.5" />Order No
                  <span className="text-zinc-400 font-normal ml-1">— auto-marks sold when order is fulfilled & paid</span>
                </label>
                <input type="text" value={form.orderNo} onChange={(e) => setForm({ ...form, orderNo: e.target.value })}
                  placeholder="e.g. 1042"
                  className="w-full border border-zinc-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-zinc-400" />
              </div>

              {/* Notes */}
              <div>
                <label className="text-xs font-medium text-zinc-600 block mb-1">Notes</label>
                <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  placeholder="Extra details…" rows={2}
                  className="w-full border border-zinc-200 rounded-xl px-4 py-2.5 text-sm resize-none focus:outline-none focus:border-zinc-400" />
              </div>

              <button onClick={save} disabled={saving || !form.name || !form.weightG}
                className="w-full bg-zinc-900 text-white rounded-xl py-3 text-sm font-medium hover:bg-zinc-700 disabled:opacity-40 flex items-center justify-center gap-2">
                {saving ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle size={15} />}
                {saving ? "Saving…" : editItem ? "Save Changes" : "Add to Inventory"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
