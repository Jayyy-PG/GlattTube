import { expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MediaCard } from './MediaCard'
import type { MediaItem } from '@shared/types'
it('exposes separate keyboard controls without nested buttons in cloud cards', () => {
 const item = {id:'x',title:'Synthetic',path:'x.mp4',type:'video',tags:[],category:'Test',filedate:'2026-01-01',size:1} as unknown as MediaItem
 const html = renderToStaticMarkup(createElement(MediaCard, { item, width: 240, thumbHeight:135, onOpen:()=>{}, cloud:true, markable:true }))
 expect(html).toContain('data-media-id="x"')
 expect(html).toContain('role="group"')
 const buttons = html.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? []
 expect(buttons.length).toBe(2)
 expect(buttons.every(button => (button.match(/<button/g) ?? []).length === 1)).toBe(true)
})
