-- Run after edit-map.lua so edit mode still identifies the original code block.
function CodeBlock(block)
  if not block.classes:includes('tikz') then return nil end
  local svg = pandoc.pipe('uv', {
    'run', '--no-project', '.slides-reveal/scripts/tikz.py'
  }, block.text)
  return pandoc.RawBlock('html',
    '<div class="diagram"><img class="nostretch" alt="TikZ diagram" ' ..
    'style="display:block;width:100%;max-height:650px;object-fit:contain;margin:0" ' ..
    'src="data:image/svg+xml;base64,' .. svg .. '"></div>')
end
