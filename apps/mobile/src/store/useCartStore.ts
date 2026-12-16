import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

export interface CartItem {
  id: string; // productId
  title: string;
  price: number;
  quantity: number;
  thumbnailUrl: string | null;
  artisanName: string;
  category: string;
  maxOrderLimit?: number;
}

export function checkoutLines(items: CartItem[], details: { id: string; pricing: { recommendedPrice?: number | null } }[]) {
  const prices = new Map(details.map(p => [p.id, p.pricing.recommendedPrice]));
  return items.map(({ id, quantity }) => ({ productId: id, quantity, expectedPrice: prices.get(id) ?? 0 }));
}

interface CartStore {
  items: CartItem[];
  owner: string | null;
  ready: boolean;
  purchased: (items: CartItem[]) => void;
  addToCart: (
    item: Omit<CartItem, 'quantity'>,
    quantity?: number,
    maxOrderLimit?: number,
  ) => void;
  removeFromCart: (productId: string) => void;
  updateQuantity: (
    productId: string,
    quantity: number,
    maxOrderLimit?: number,
  ) => void;
  getItemQuantity: (productId: string) => number;
  clearCart: () => void;
  getTotalCount: () => number;
  getTotalAmount: () => number;
}

export const useCartStore = create<CartStore>((set, get) => ({
  items: [],
  owner: null,
  ready: false,
  purchased: (lines) => set(state => ({
    items: state.items.map(item => ({
      ...item, quantity: item.quantity - (lines.find(line => line.id === item.id)?.quantity ?? 0),
    })).filter(item => item.quantity > 0),
  })),

  addToCart: (item, quantity = 1, maxOrderLimit) => {
    const limit = maxOrderLimit ?? item.maxOrderLimit ?? 999;
    if (!get().ready || !Number.isInteger(quantity) || quantity < 1 || !Number.isInteger(limit) ||
        limit < 1 || !Number.isFinite(item.price) || item.price <= 0) return;
    const items = get().items;
    const old = items.find(i => i.id === item.id);
    const line = { ...item, quantity: Math.min(limit, quantity + (old?.quantity ?? 0)), maxOrderLimit: limit };
    set({ items: old ? items.map(i => i.id === item.id ? line : i) : [...items, line] });
  },

  removeFromCart: (productId: string) => {
    set({ items: get().items.filter((i) => i.id !== productId) });
  },

  updateQuantity: (productId: string, quantity: number, maxOrderLimit) => {
    if (!Number.isSafeInteger(quantity)) return;
    if (quantity <= 0 || maxOrderLimit === 0) {
      get().removeFromCart(productId);
      return;
    }

    const updated = get().items.map((i) => {
      if (i.id === productId) {
        const limit = maxOrderLimit ?? i.maxOrderLimit ?? 999;
        return { ...i, maxOrderLimit: limit, quantity: Math.min(limit, quantity) };
      }
      return i;
    });
    set({ items: updated });
  },

  getItemQuantity: (productId: string) => {
    const item = get().items.find((i) => i.id === productId);
    return item ? item.quantity : 0;
  },

  clearCart: () => {
    set({ items: [] });
  },

  getTotalCount: () => {
    return get().items.reduce((sum, item) => sum + item.quantity, 0);
  },

  getTotalAmount: () => {
    return get().items.reduce((sum, i) => sum + Math.round(i.price * 100) * i.quantity, 0) / 100;
  },
}));


let generation = 0;
let saving = Promise.resolve();
useCartStore.subscribe((state, previous) => {
  if (!state.ready || !state.owner || state.items === previous.items) return;
  saving = saving.then(() => AsyncStorage.setItem('cart:' + state.owner, JSON.stringify(state.items)))
    .catch(() => console.warn('Unable to persist cart'));
});

export async function loadCart(owner: string | null) {
  if (useCartStore.getState().owner === owner) return;
  const request = ++generation;
  useCartStore.setState({ owner, ready: false, items: [] });
  if (!owner) return;
  await saving;
  let items: CartItem[] = [];
  try {
    const saved = JSON.parse((await AsyncStorage.getItem('cart:' + owner)) ?? '[]');
    if (Array.isArray(saved)) items = saved.filter(i => i && typeof i.id === 'string' &&
      Number.isFinite(i.price) && i.price > 0 && Number.isSafeInteger(i.quantity) && i.quantity > 0);
  } catch { console.warn('Unable to load cart'); }
  if (generation === request) useCartStore.setState({ items, ready: true });
}
