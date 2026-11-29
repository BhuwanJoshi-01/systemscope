import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL;
export const api = axios.create({ baseURL: API_URL });

export const listProducts = () => api.get('/products');
export const getProduct = (id: string) => api.get(`/products/${id}`);
export const createOrder = (order: unknown) => api.post('/orders', order);

export async function search(term: string) {
  const res = await fetch(`${API_URL}/search?q=${encodeURIComponent(term)}`);
  return res.json();
}

export function cancelOrder(orderId: string) {
  return fetch(`${API_URL}/orders/${orderId}`, { method: 'DELETE' });
}

export const live = () => new WebSocket(`${import.meta.env.VITE_WS_URL}/live`);
export const events = () => new EventSource('/api/events');
export const charge = () => fetch('https://api.stripe.com/v1/charges', { method: 'POST' });
