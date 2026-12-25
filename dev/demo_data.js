// Made-up stock and movements for `npm run demo`. No real shop, supplier or person.
module.exports = function loadDemo(ss, api) {
  const day = (n) => new Date(Date.now() - n * 864e5 + 330 * 60000).toISOString().slice(0, 10); // IST date, n days ago
  const owner = api('createFirstAdmin', { setupCode: '1234', name: 'Demo Owner', username: 'owner', password: 'demo123' }).token;
  api('saveUser', { username: 'helper', name: 'Demo Helper', password: 'demo123', role: 'normal' }, owner);
  const helper = api('login', { username: 'helper', password: 'demo123' }).token;

  // Opening stock: about 1.5 to 3.5 times each item's reorder level, the same on every run.
  api('catalog', {}, owner).items.forEach((it, i) => {
    const n = it.reorderAt * (1.5 + (i * 7 % 5) / 2);
    ss.getSheetByName(it.category).getRange(it.row, 2).setValue(it.unit === 'kg' || it.unit === 'litre' ? Math.round(n * 4) / 4 : Math.round(n));
  });

  const moves = [
    [12, 'In', 'EX/1181', 'Example Wholesale Traders', [['Wheat Atta', 100], ['Sugar', 50], ['Toor Dal (Arhar)', 30]]],
    [10, 'Out', '', 'Counter sales', [['Wheat Atta', 62.5], ['Sugar', 48], ['Milk Packets', 34], ['Bread', 9]]],
    [8, 'In', 'SD-0093', 'Sample Dairy Supply', [['Milk Packets', 40], ['Paneer', 3], ['Eggs', 120]]],
    [6, 'Out', '', 'Counter sales', [['Everyday Rice', 71.5], ['Mustard Oil', 22], ['Instant Noodles', 41], ['Eggs', 150]]],
    [4, 'In', '2207', 'Test Home Care Agency', [['Detergent Powder', 20], ['Bathing Soap', 48], ['Toothpaste', 24]]],
    [2, 'Out', '', 'Counter sales', [['Toor Dal (Arhar)', 41.75], ['Ghee', 6.5], ['Biscuits', 58], ['Bathing Soap', 19], ['Matchboxes', 80]]],
    [1, 'Out', '', 'Damaged: packets torn', [['Poha (Flattened Rice)', 1.5]]]
  ];
  for (const [ago, direction, billNo, party, lines] of moves) {
    api('submitEntry', {
      direction, date: day(ago), billNo, billDate: billNo ? day(ago) : '', from: direction === 'In' ? party : '', to: direction === 'Out' ? party : '',
      lines: lines.map(([item, qty]) => ({ item, qty }))
    }, owner);
  }
  api('submitEntry', { // waiting for the owner's approval
    direction: 'In', date: day(0), billNo: 'EX/1204', billDate: day(0), from: 'Example Wholesale Traders',
    lines: [{ item: 'Besan (Gram Flour)', qty: 20 }, { item: 'Quinoa', qty: 5 }]
  }, helper);
};
