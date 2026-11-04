import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
const source = readFileSync(new URL('../src/components/VaultList.vue', import.meta.url), 'utf8')
const code = source.slice(source.indexOf('function toggleCategoryMenu()'), source.indexOf('\nfunction selectFolder('))
function fixture() {
  const events = []; const categoryMenu = { value: { open: false } }; const search = { value: 'global query' }
  const selectedCategory = { value: 'all' }; const selectedFolder = { value: 'folder' }; const selectedCollection = { value: 'collection' }
  const handler = Function('categoryMenu','search','selectedCategory','selectedFolder','selectedCollection','emit','defineExpose','storeNavigationSelection',
    `${code};return {toggleCategoryMenu,closeCategoryMenu,selectCategory};`)(categoryMenu,search,selectedCategory,selectedFolder,selectedCollection,
    (...args)=>events.push(args),()=>{},()=>{})
  return { ...handler, events, categoryMenu, search, selectedCategory, selectedFolder, selectedCollection }
}
test('opening a category menu reports its open state synchronously, before a delayed HTML toggle event', () => {
  const f = fixture(); f.toggleCategoryMenu()
  assert.equal(f.categoryMenu.value.open,true)
  assert.deepEqual(f.events,[['category-menu-change',true]])
  f.toggleCategoryMenu()
  assert.equal(f.categoryMenu.value.open,false)
  assert.deepEqual(f.events.at(-1),['category-menu-change',false])
})
test('Escape/outside-close reports menu closure immediately', () => {
  const f=fixture();f.toggleCategoryMenu();f.closeCategoryMenu()
  assert.equal(f.categoryMenu.value.open,false)
  assert.deepEqual(f.events.at(-1),['category-menu-change',false])
})
test('choosing a category ends global search, clears folder context and closes the menu before opening results', () => {
  const f=fixture();f.toggleCategoryMenu();f.selectCategory('totp')
  assert.equal(f.search.value,'');assert.equal(f.selectedCategory.value,'totp')
  assert.equal(f.selectedFolder.value,null);assert.equal(f.selectedCollection.value,null)
  assert.deepEqual(f.events.slice(-2),[['category-menu-change',false],['navigate']])
})
