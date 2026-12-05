import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Select } from './Select'

it('renders a named closed selection without requiring a browser document', () => {
  const html = renderToStaticMarkup(createElement(Select, { label: 'Kategorie', value: 'tests', options: [{ value: 'tests', label: 'Tests' }], onChange: () => {} }))
  expect(html).toContain('aria-label="Kategorie"')
  expect(html).toContain('aria-expanded="false"')
  expect(html).toContain('Tests')
})
