--[[ edit-map.lua: block map for edit mode (E, .slides-reveal/theme/edit-layout.html).

Numbers the top-level blocks of every slide: slide ordinal S (1 = the first # or ## heading,
0 = anything before it; the title slide comes from the YAML and has no blocks here), block
ordinal B within the slide (0, 1, ...), a kind and a short text fingerprint.

Render mode (the normal render, listed under `filters:` in slides.qmd):
  wraps each block in HTML comments  <!--eb S B kind fp id-->  ...  <!--/eb-->
  (comments are not elements, so the layout's child selectors in custom.scss are unaffected),
  puts data-eb="S B" on lone images (Quarto may move an image out of its paragraph) and
  data-eb-col="i" on each .column of a .columns block, and writes
  window.EDIT_SRC = {hash: "<sha1 of slides.qmd>"} into the page head.
  Does nothing when the metadata says edit-map: false (.slides-reveal/scripts/export.sh renders exports so).

Dump mode (pandoc -L .slides-reveal/theme/edit-map.lua -M edit-map-dump=true, run by .slides-reveal/scripts/qmd_blocks.py):
  no markers; the same numbering, plus the source chunk each block came from (sentinel
  comments <!--@@cN@@--> the helper puts before every chunk), as JSON in meta['edit-map'].
  The helper refuses an edit unless the page's marker and the dump agree.
]]

local function flag(v)
  if v == nil then return nil end
  if type(v) == 'boolean' then return v end
  local s = pandoc.utils.stringify(v)
  if s == 'true' or s == 'yes' then return true end
  if s == 'false' or s == 'no' then return false end
  return nil
end

-- letters and digits only, lower case, first 24 (the browser and the helper use the same rule)
local function norm(s)
  return ((s or ''):gsub('[^A-Za-z0-9]', '')):lower():sub(1, 24)
end

local strip = {
  Math = function() return {} end,
  Note = function() return {} end,
  RawInline = function() return {} end,
}

local function text_of(b)
  local ok, r = pcall(function() return pandoc.utils.stringify(b:walk(strip)) end)
  if ok then return r end
  ok, r = pcall(pandoc.utils.stringify, b)
  return ok and r or ''
end

local function lone_image(b)
  if b.t ~= 'Para' and b.t ~= 'Plain' then return nil end
  local img
  for _, il in ipairs(b.content) do
    if il.t == 'Image' then
      if img then return nil end
      img = il
    elseif il.t ~= 'Space' and il.t ~= 'SoftBreak' then
      return nil
    end
  end
  return img
end

local function has_class(b, c)
  return b.classes ~= nil and b.classes:includes(c)
end

local function kind(b)
  local t = b.t
  if lone_image(b) then return 'image' end
  if t == 'Para' or t == 'Plain' then return 'para' end
  if t == 'BulletList' then return 'ul' end
  if t == 'OrderedList' then return 'ol' end
  if t == 'CodeBlock' then return 'code' end
  if t == 'RawBlock' then
    return b.text:match('^%s*<!%-%-') and 'comment' or 'raw'
  end
  if t == 'Div' then
    if has_class(b, 'notes') then return 'notes' end
    if has_class(b, 'columns') then return 'columns' end
    return 'div'
  end
  if t == 'Figure' then return 'figure' end
  if t == 'Table' then return 'table' end
  if t == 'BlockQuote' then return 'quote' end
  if t == 'Header' then return 'header' end
  if t == 'DefinitionList' then return 'dl' end
  if t == 'LineBlock' then return 'lines' end
  return norm(t)
end

local function first_image_src(b)
  local src = ''
  pcall(function()
    b:walk({ Image = function(i) if src == '' then src = i.src end end })
  end)
  return src
end

local function fingerprint(b, k)
  local f
  if k == 'image' or k == 'figure' then
    local src = first_image_src(b)
    f = 'img' .. norm(src:match('[^/]*$') or src)
  elseif b.t == 'RawBlock' then
    f = norm((b.text:gsub('<[^>]*>', ' ')))
  else
    f = norm(text_of(b))
  end
  if f == '' then f = '_' end
  return f
end

local function slide_level(meta)
  if PANDOC_WRITER_OPTIONS and PANDOC_WRITER_OPTIONS.slide_level then
    return PANDOC_WRITER_OPTIONS.slide_level
  end
  local v = meta['slide-level']
  if v then return tonumber(pandoc.utils.stringify(v)) or 2 end
  return 2
end

local function set_attr(el, key, value)
  if el.attributes then el.attributes[key] = value end
end

function Pandoc(doc)
  local meta = doc.meta
  -- Keep cover layout in downloads and print output, even without edit markers.
  if quarto and quarto.doc and quarto.doc.include_text then
    -- Both the working deck and exports use the same saved colors.
    local colors = meta['slides-colors']
    if type(colors) == 'table' then
      local settings = {}
      for key, value in pairs(colors) do
        settings[key] = pandoc.utils.stringify(value)
      end
      quarto.doc.include_text('in-header', '<script>window.SLIDE_COLORS = ' ..
        pandoc.json.encode(settings):gsub('<', '\\u003c') .. ';</script>')
    end
    local fields = {}
    for _, field in ipairs({'title', 'subtitle', 'author', 'institute', 'date'}) do
      local layout = {}
      for _, key in ipairs({'size', 'width', 'left', 'top'}) do
        local value = meta['cover-' .. field .. '-' .. key]
        if value then layout[key] = pandoc.utils.stringify(value) end
      end
      if next(layout) then fields[field] = layout end
    end
    if next(fields) then
      quarto.doc.include_text('in-header', '<script>window.COVER_FIELDS = ' ..
        pandoc.json.encode(fields):gsub('<', '\\u003c') ..
        '; window.COVER_LAYOUT = window.COVER_FIELDS.title;</script>')
    end
  end
  if flag(meta['edit-map']) == false then return nil end
  local dump = flag(meta['edit-map-dump']) == true
  if not dump and not (FORMAT:match('html') or FORMAT:match('revealjs')) then return nil end

  local level = slide_level(meta)
  local slide, block, id, chunk = 0, 0, '', nil
  local out, blocks, slides = {}, {}, { { s = 0, id = '' } }

  for _, b in ipairs(doc.blocks) do
    local sentinel = dump and b.t == 'RawBlock' and b.text:match('^<!%-%-@@c(%d+)@@%-%->%s*$')
    if sentinel then
      chunk = tonumber(sentinel)
    elseif b.t == 'Div' and (has_class(b, 'quarto-auto-generated-content')
        or (has_class(b, 'hidden') and (b.identifier or ''):match('^%x+%-%x+%-%x+%-%x+%-%x+$'))) then
      out[#out + 1] = b          -- added by Quarto itself, not written in slides.qmd
    elseif b.t == 'Header' and b.level <= level then
      slide, block, id = slide + 1, 0, b.identifier or ''
      if not dump then set_attr(b, 'data-eb-title', tostring(slide)) end
      slides[#slides + 1] = { s = slide, id = id, chunk = chunk }
      out[#out + 1] = b
    elseif b.t == 'HorizontalRule' then
      slide, block, id = slide + 1, 0, ''
      slides[#slides + 1] = { s = slide, id = id, chunk = chunk }
      out[#out + 1] = b
    else
      local k = kind(b)
      local f = fingerprint(b, k)
      local cols = {}
      if k == 'columns' then
        local i = 0
        for _, c in ipairs(b.content) do
          if c.t == 'Div' and has_class(c, 'column') then
            cols[#cols + 1] = norm(text_of(c))
            if not dump then set_attr(c, 'data-eb-col', tostring(i)) end
            i = i + 1
          end
        end
      end
      if dump then
        blocks[#blocks + 1] = { s = slide, b = block, k = k, fp = f, id = id,
                                chunk = chunk or -1, cols = cols }
        out[#out + 1] = b
      else
        if k == 'image' then
          set_attr(lone_image(b), 'data-eb', slide .. ' ' .. block)
        elseif k == 'figure' then
          b = b:walk({ Image = function(i) set_attr(i, 'data-eb', slide .. ' ' .. block); return i end })
        end
        out[#out + 1] = pandoc.RawBlock('html',
          string.format('<!--eb %d %d %s %s %s-->', slide, block, k, f, id))
        out[#out + 1] = b
        out[#out + 1] = pandoc.RawBlock('html', '<!--/eb-->')
      end
      block = block + 1
    end
  end

  if dump then
    doc.meta['edit-map'] = pandoc.json.encode({ slides = slides, blocks = blocks })
  else
    local hash = ''
    local path = quarto and quarto.doc and quarto.doc.input_file
    if path then
      local fh = io.open(path, 'rb')
      if fh then
        hash = pandoc.utils.sha1(fh:read('a'))
        fh:close()
      end
    end
    if quarto and quarto.doc and quarto.doc.include_text then
      if hash ~= '' and pandoc.path.filename(path) == 'slides.qmd' then
        local url = os.getenv('SLIDES_FILE_EDITOR') or
          pandoc.pipe('python3', {'.slides-reveal/scripts/file-editor.py', '--start'}, ''):gsub('%s+$', '')
        quarto.doc.include_text('in-header', '<script>window.FILE_EDITOR = ' .. pandoc.json.encode(url) .. ';</script>')
      end
      quarto.doc.include_text('in-header',
        '<script>window.EDIT_SRC = {hash: "' .. hash .. '"};</script>')
    end
  end
  doc.blocks = out
  return doc
end
