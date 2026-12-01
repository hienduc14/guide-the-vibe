import { setupFilter } from './filter.js';
import { setupFavorites } from './favorites.js';

const drinks = [
  { id: 'latte', name: 'Latte dịu dàng', category: 'Cà phê', price: '45.000đ', icon: '☕' },
  { id: 'matcha', name: 'Matcha mây', category: 'Trà', price: '49.000đ', icon: '🍵' },
  { id: 'peach', name: 'Trà đào nắng', category: 'Trà', price: '42.000đ', icon: '🍑' },
  { id: 'cocoa', name: 'Ca cao ấm', category: 'Khác', price: '39.000đ', icon: '🍫' },
];
const menu = document.querySelector('#menu');
const favorites = setupFavorites();
function render(items) {
  menu.replaceChildren(...items.map((drink) => {
    const card = document.createElement('article');
    card.className = 'card';
    card.innerHTML = `<div class="art" aria-hidden="true">${drink.icon}</div><h3>${drink.name}</h3><p>${drink.category}</p><div class="card-bottom"><span>${drink.price}</span></div>`;
    favorites.attach(card.querySelector('.card-bottom'), drink);
    return card;
  }));
}
setupFilter(document.querySelector('#filters'), drinks, render);
