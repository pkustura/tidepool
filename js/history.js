// Session history of colonies, kept as recipes (see captureRecipe in
// main.js). The list only grows: New colony always appends, and stepping
// back never drops anything. It lives in memory for the session.
export function createHistory(){
  const list = [];
  let current = -1;
  return {
    // Append a recipe and make it current; returns its index.
    record(recipe){ list.push(recipe); current = list.length - 1; return current; },
    // Replace an entry, e.g. with a colony's latest settings as it's left.
    update(index, recipe){ if (index >= 0 && index < list.length) list[index] = recipe; },
    // Make an entry current and return it.
    select(index){ current = index; return list[index]; },
    entries(){ return list.slice(); },
    currentIndex(){ return current; }
  };
}
