import { handleBound } from './bound'
import {
  renameCategory,
  mergeCategories,
  hideCategory,
  showCategory,
  dissolveCategory,
  pinCategory,
  unpinCategory
} from '../services/categories'

export function registerCategoriesIpc(): void {
  handleBound('categories:rename', (_e, from: string, to: string) => renameCategory(from, to))
  handleBound('categories:merge', (_e, sources: string[], target: string) =>
    mergeCategories(sources, target)
  )
  handleBound('categories:hide', (_e, name: string) => hideCategory(name))
  handleBound('categories:show', (_e, name: string) => showCategory(name))
  handleBound('categories:dissolve', (_e, name: string) => dissolveCategory(name))
  handleBound('categories:pin', (_e, name: string) => pinCategory(name))
  handleBound('categories:unpin', (_e, name: string) => unpinCategory(name))
}
