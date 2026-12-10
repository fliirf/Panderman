"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { loadCart, saveCart } from "@/app/actions";
import { authClient } from "@/lib/auth-client";
import type { CartLine, ISODate } from "@/lib/types";

// Tamu: localStorage. Login: digabung dengan keranjang di akun lalu disimpan ke server (FR-12).
type Cart = { lines: CartLine[]; eventStart?: ISODate; eventEnd?: ISODate };
type Ctx = Cart & {
  ready: boolean;
  count: number;
  add: (line: CartLine) => void;
  setQty: (kind: CartLine["kind"], id: string, qty: number) => void;
  remove: (kind: CartLine["kind"], id: string) => void;
  setEvent: (start?: ISODate, end?: ISODate) => void;
  clear: () => void;
};

const CartContext = createContext<Ctx | null>(null);
const KEY = "pdm-cart";

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [cart, setCart] = useState<Cart>({ lines: [] });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sinkron sekali dari localStorage setelah hidrasi
      if (saved) setCart(JSON.parse(saved));
    } catch {}
    setReady(true);
  }, []);

  useEffect(() => {
    if (ready) localStorage.setItem(KEY, JSON.stringify(cart));
  }, [cart, ready]);

  // Sinkron akun: saat login gabungkan keranjang server + lokal; saat logout kosongkan keranjang di perangkat ini.
  const userId = authClient.useSession().data?.user.id;
  const [synced, setSynced] = useState<string | null>(null);
  const lastUser = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!ready) return;
    if (!userId) {
      if (lastUser.current) setCart({ lines: [] }); // logout: kosongkan keranjang di perangkat ini
      lastUser.current = undefined;
      return;
    }
    if (lastUser.current === userId) return;
    lastUser.current = userId;
    loadCart().then((server) => {
      if (server) {
        setCart((local) => ({
          lines: [...server.lines, ...local.lines.filter((l) => !server.lines.some((s) => s.kind === l.kind && s.id === l.id))],
          eventStart: local.eventStart ?? server.eventStart,
          eventEnd: local.eventStart ? local.eventEnd : server.eventEnd,
        }));
      }
      setSynced(userId);
    });
  }, [userId, ready]);

  useEffect(() => {
    if (!synced || synced !== userId) return;
    const t = setTimeout(() => saveCart(cart), 400);
    return () => clearTimeout(t);
  }, [cart, synced, userId]);

  const same = (l: CartLine, kind: string, id: string) => l.kind === kind && l.id === id;

  const value: Ctx = {
    ...cart,
    ready,
    count: cart.lines.length,
    add: (line) =>
      setCart((c) => {
        const found = c.lines.find((l) => same(l, line.kind, line.id));
        const lines = found
          ? c.lines.map((l) => (l === found ? { ...l, qty: l.qty + line.qty } : l))
          : [...c.lines, line];
        return { ...c, lines };
      }),
    setQty: (kind, id, qty) =>
      setCart((c) => ({ ...c, lines: c.lines.map((l) => (same(l, kind, id) ? { ...l, qty: Math.max(1, qty) } : l)) })),
    remove: (kind, id) => setCart((c) => ({ ...c, lines: c.lines.filter((l) => !same(l, kind, id)) })),
    setEvent: (eventStart, eventEnd) => setCart((c) => ({ ...c, eventStart, eventEnd: eventEnd ?? eventStart })),
    clear: () => setCart({ lines: [] }),
  };

  return <CartContext value={value}>{children}</CartContext>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart harus di dalam CartProvider");
  return ctx;
}
