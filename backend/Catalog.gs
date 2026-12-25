/**
 * STARTER CATALOGUE: a typical Indian kirana (grocery) store.
 *
 * setupStockSheet() turns this into one tab per category in your Google Sheet.
 * Change it to suit your shop BEFORE running setup. After setup the sheet is the source of truth:
 * add items from the app (Admin > Add item), not here.
 *
 * Each item is [name, unit, reorder at].
 *   unit        what you count stock in. Bills are converted to it (4 bags x 25 kg = 100 kg).
 *   reorder at  the item shows as low when stock falls to this number or below.
 * Leave `section` out for a category that doesn't need sub-headings.
 */
var CATALOG = [
  { category: 'Staples', groups: [
    { section: 'ATTA, RICE AND GRAINS', items: [
      ['Wheat Atta', 'kg', 50], ['Basmati Rice', 'kg', 25], ['Everyday Rice', 'kg', 50], ['Poha (Flattened Rice)', 'kg', 10],
      ['Suji / Rava (Semolina)', 'kg', 10], ['Maida (Refined Flour)', 'kg', 10], ['Besan (Gram Flour)', 'kg', 10],
      ['Jowar Atta', 'kg', 5], ['Bajra Atta', 'kg', 5], ['Ragi Flour', 'kg', 5], ['Dalia (Broken Wheat)', 'kg', 5], ['Sabudana', 'kg', 5]
    ] },
    { section: 'DAL AND PULSES', items: [
      ['Toor Dal (Arhar)', 'kg', 15], ['Moong Dal', 'kg', 10], ['Masoor Dal', 'kg', 10], ['Chana Dal', 'kg', 10], ['Urad Dal', 'kg', 10],
      ['Rajma', 'kg', 5], ['Kabuli Chana', 'kg', 5], ['Kala Chana', 'kg', 5], ['Whole Moong', 'kg', 5], ['Lobia (Black-eyed Beans)', 'kg', 5]
    ] }
  ] },
  { category: 'Oils and Ghee', groups: [{ items: [
    ['Mustard Oil', 'litre', 15], ['Groundnut Oil', 'litre', 10], ['Sunflower Oil', 'litre', 15], ['Soybean Oil', 'litre', 10],
    ['Rice Bran Oil', 'litre', 5], ['Coconut Oil', 'litre', 5], ['Til Oil (Sesame)', 'litre', 3], ['Ghee', 'litre', 5], ['Vanaspati', 'kg', 5]
  ] }] },
  { category: 'Spices and Masalas', groups: [{ items: [
    ['Haldi (Turmeric)', 'kg', 2], ['Red Chilli Powder', 'kg', 2], ['Dhania Powder (Coriander)', 'kg', 2], ['Jeera (Cumin)', 'kg', 2],
    ['Rai (Mustard Seeds)', 'kg', 1], ['Garam Masala', 'kg', 1], ['Kali Mirch (Black Pepper)', 'kg', 0.5], ['Hing (Asafoetida)', 'kg', 0.25],
    ['Ajwain', 'kg', 0.5], ['Methi Seeds', 'kg', 0.5], ['Elaichi (Cardamom)', 'kg', 0.25], ['Laung (Cloves)', 'kg', 0.25],
    ['Ready Masala Packs', 'pack', 10]
  ] }] },
  { category: 'Sugar, Salt, Jaggery', groups: [{ items: [
    ['Sugar', 'kg', 50], ['Salt', 'kg', 20], ['Gur (Jaggery)', 'kg', 10], ['Honey', 'pack', 5]
  ] }] },
  { category: 'Packaged Foods', groups: [{ items: [
    ['Biscuits', 'pack', 30], ['Namkeen and Bhujia', 'pack', 20], ['Chips', 'pack', 30], ['Instant Noodles', 'pack', 30],
    ['Seviyan and Pasta', 'pack', 10], ['Breakfast Cereals', 'pack', 5], ['Ketchup and Sauces', 'pack', 6], ['Achar (Pickles)', 'pack', 6],
    ['Papad', 'pack', 10], ['Jam', 'pack', 4], ['Rusk', 'pack', 10], ['Toffees and Chocolates', 'pcs', 50], ['Dry Fruits', 'kg', 2],
    ['Ready-to-cook Mixes', 'pack', 8]
  ] }] },
  { category: 'Beverages', groups: [{ items: [
    ['Tea Leaves', 'kg', 5], ['Tea Bags', 'pack', 5], ['Instant Coffee', 'pack', 6], ['Filter Coffee Powder', 'kg', 2],
    ['Packaged Drinking Water', 'bottle', 24], ['Soft Drinks', 'bottle', 24], ['Fruit Juices', 'pack', 12], ['Sharbat and Squash', 'bottle', 4],
    ['Malt Health Drinks', 'pack', 4]
  ] }] },
  { category: 'Dairy, Bread, Eggs', groups: [{ items: [
    ['Milk Packets', 'pack', 20], ['Dahi (Curd)', 'pack', 10], ['Paneer', 'kg', 2], ['Butter', 'pack', 5], ['Cheese Slices', 'pack', 5],
    ['Bread', 'pack', 8], ['Eggs', 'pcs', 60]
  ] }] },
  { category: 'Personal Care', groups: [{ items: [
    ['Bathing Soap', 'pcs', 24], ['Shampoo', 'pcs', 20], ['Hair Oil', 'pcs', 10], ['Toothpaste', 'pcs', 12], ['Toothbrush', 'pcs', 12],
    ['Face Cream', 'pcs', 6], ['Talcum Powder', 'pcs', 6], ['Shaving Cream and Razors', 'pcs', 10], ['Deodorant', 'pcs', 5], ['Hand Wash', 'pcs', 6]
  ] }] },
  { category: 'Household Cleaning', groups: [{ items: [
    ['Detergent Powder', 'kg', 10], ['Detergent Bar', 'pcs', 20], ['Dishwash Bar', 'pcs', 20], ['Dishwash Liquid', 'bottle', 8],
    ['Floor Cleaner', 'bottle', 6], ['Toilet Cleaner', 'bottle', 6], ['Phenyl', 'bottle', 6], ['Scrubbers', 'pcs', 15],
    ['Garbage Bags', 'pack', 8], ['Mosquito Repellent', 'pack', 10]
  ] }] },
  { category: 'Baby and Feminine Care', groups: [{ items: [
    ['Baby Diapers', 'pack', 6], ['Baby Wipes', 'pack', 5], ['Baby Soap', 'pcs', 6], ['Baby Oil', 'bottle', 4], ['Cotton Wool', 'pack', 5],
    ['Sanitary Pads', 'pack', 12]
  ] }] },
  { category: 'Pooja Items', groups: [{ items: [
    ['Agarbatti', 'pack', 15], ['Kapoor (Camphor)', 'pack', 8], ['Candles', 'pack', 8]
  ] }] },
  { category: 'Daily Needs', groups: [{ items: [
    ['Batteries', 'pcs', 20], ['Matchboxes', 'pcs', 50], ['Notebooks and Pens', 'pcs', 20]
  ] }] }
];
