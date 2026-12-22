-- micro init.lua (goldengate): VS Code style "copy line up / down" (bound to Ctrl+Shift+Up / Down in bindings.json).
-- micro's own DuplicateLine leaves the cursor at the end of the copy; this keeps the column, and with a selection
-- copies every selected line and keeps the selection on the copy, the way VS Code does.
local buffer = import("micro/buffer")
local util = import("micro/util")

local function copyLines(bp, down)
    local c, b = bp.Cursor, bp.Buf
    local sel = c:HasSelection()
    local a, z = -c.CurSelection[1], -c.CurSelection[2]
    if sel and a:GreaterThan(z) then a, z = z, a end
    local y1, y2 = c.Loc.Y, c.Loc.Y
    if sel then
        y1, y2 = a.Y, z.Y
        if z.X == 0 and z.Y > a.Y then y2 = z.Y - 1 end   -- a selection ending at column 0 stops on the line above
    end
    local lines = {}
    for y = y1, y2 do lines[#lines + 1] = b:Line(y) end
    local loc = -c.Loc
    b:Insert(buffer.Loc(util.CharacterCountInString(b:Line(y2)), y2), "\n" .. table.concat(lines, "\n"))
    local dy = down and (y2 - y1 + 1) or 0                -- up: stay on the upper copy (the original lines)
    if sel then
        c:SetSelectionStart(buffer.Loc(a.X, a.Y + dy))
        c:SetSelectionEnd(buffer.Loc(z.X, z.Y + dy))
    end
    c:GotoLoc(buffer.Loc(loc.X, loc.Y + dy))
    bp:Relocate()
    return true
end

function copyLinesDown(bp) return copyLines(bp, true) end
function copyLinesUp(bp) return copyLines(bp, false) end

-- Select with the mouse = copied to the clipboard (Ctrl+V anywhere), like kitty's copy_on_select clipboard.
-- micro's own MouseRelease puts the selection in the primary selection (useprimary); this adds the clipboard.
-- -1 = micro's clipboard register (internal/clipboard ClipboardReg; the module is not exported to Lua).
-- Double / triple click select in MousePress, and their release lands here too.
function mouseReleaseCopy(bp, te)
    bp:MouseRelease(te)
    if bp.Cursor:HasSelection() then bp.Cursor:CopySelection(-1) end
    return true
end

-- ------------------------------------------------------------------ indentation, VS Code style
-- micro's autoclose plugin already turns  {|}  + Enter into an indented block. These two cover the rest:
--   Enter after a line ending in { ( [  (or : in Python) indents the new line one level;
--   typing } ) ] as the first thing on a line lines it up with the line holding its opening bracket.
local closerOf = { ["{"] = "}", ["("] = ")", ["["] = "]" }
local openerOf = { ["}"] = "{", [")"] = "(", ["]"] = "[" }

function onInsertNewline(bp)
    snippetsEnd()
    local b, c = bp.Buf, bp.Cursor
    if c.Y == 0 then return true end
    local prev = b:Line(c.Y - 1)
    local last = prev:gsub("%s+$", ""):sub(-1)
    local py = b.Settings["filetype"] == "python" and last == ":"
    if not (closerOf[last] or py) then return true end
    local cur = b:Line(c.Y)
    if util.GetLeadingWhitespace(cur) ~= util.GetLeadingWhitespace(prev) then return true end   -- already done
    if closerOf[last] and cur:match("^%s*(.)") == closerOf[last] then return true end         -- {|} case
    bp:InsertTab()
    return true
end

local function alignCloser(bp, r)
    local open = openerOf[r]
    if not open then return true end
    local b, c = bp.Buf, bp.Cursor
    local line = b:Line(c.Y)
    local ws = line:match("^(%s*)")
    if line:sub(#ws + 1, #ws + 1) ~= r or c.X ~= #ws + 1 then return true end   -- not the first thing on the line
    local depth = 0
    for y = c.Y, math.max(0, c.Y - 5000), -1 do
        local l = b:Line(y)
        for i = (y == c.Y) and #ws or #l, 1, -1 do
            local ch = l:sub(i, i)
            if ch == r then
                depth = depth + 1
            elseif ch == open then
                if depth == 0 then
                    local target = util.GetLeadingWhitespace(l)
                    if target ~= ws then
                        b:Remove(buffer.Loc(0, c.Y), buffer.Loc(#ws, c.Y))
                        b:Insert(buffer.Loc(0, c.Y), target)
                    end
                    return true
                end
                depth = depth - 1
            end
        end
    end
    return true
end

-- ------------------------------------------------------------------ comments  /* */  and  #include <>
-- micro's autoclose plugin closes ( [ { " ' ` . This adds, in C-like files:
--   /*  ->  /* | */            Enter inside it  ->  /*          Enter on a " * " line inside a block
--                                                    * |         comment continues it with " * ".
--                                                    */
--   Backspace right after /* removes the  */  it added;  typing * / over an existing  */  steps over it.
--   #include <  ->  #include <|>   (typing > steps over the >)
local blockComment = {
    c = true, ["c++"] = true, cuda = true, opencl = true, objc = true, java = true, kotlin = true, scala = true,
    groovy = true, csharp = true, go = true, rust = true, swift = true, dart = true, javascript = true,
    typescript = true, css = true, scss = true, less = true, php = true, glsl = true, hlsl = true, tablegen = true,
    def = true, sql = true, d = true, proto = true, verilog = true, systemverilog = true,
}

local function byteOffset(s, n)   -- bytes taken by the first n characters of s
    local i, k = 0, 0
    while i < #s and k < n do
        i = i + 1
        while i < #s and s:byte(i + 1) >= 0x80 and s:byte(i + 1) < 0xC0 do i = i + 1 end
        k = k + 1
    end
    return i
end

local function around(bp)   -- the current line split at the cursor
    local c, line = bp.Cursor, bp.Buf:Line(bp.Cursor.Y)
    local cut = byteOffset(line, c.X)
    return line:sub(1, cut), line:sub(cut + 1), line
end

local function inStringOrLineComment(before)
    local q, i = nil, 1
    while i <= #before do
        local ch = before:sub(i, i)
        if q then
            if ch == "\\" then i = i + 1 elseif ch == q then q = nil end
        elseif ch == '"' or ch == "'" then q = ch
        elseif before:sub(i, i + 1) == "//" then return true
        end
        i = i + 1
    end
    return q ~= nil
end

-- is line y inside a /* ... */ that started on an earlier line?
local function insideBlockComment(b, y)
    for k = y - 1, math.max(0, y - 500), -1 do
        local l = b:Line(k)
        local lastOpen, lastClose = nil, nil
        for p in l:gmatch("()/%*") do lastOpen = p end
        for p in l:gmatch("()%*/") do lastClose = p end
        if lastOpen and (not lastClose or lastClose < lastOpen) then return true end
        if lastClose then return false end
        if not l:match("^%s*%*") and l:match("%S") then return false end   -- a code line: not in a comment
    end
    return false
end

local function commentRune(bp, r)
    local b, c = bp.Buf, bp.Cursor
    local ft = b.Settings["filetype"]
    local before, after, line = around(bp)
    local loc = -c.Loc

    if r == "*" and blockComment[ft] then
        if after:sub(1, 2) == "*/" then                       -- typed * in front of an existing */: step over
            b:Remove(loc, buffer.Loc(loc.X + 1, loc.Y))
            return true
        end
        if after:sub(1, 3) == " */" and before:sub(-2, -2):match("%S") then   -- /*hi* | */ : eat the space too
            b:Remove(loc, buffer.Loc(loc.X + 2, loc.Y))
            return true
        end
        if before:sub(-2) == "/*" and before:sub(-3) ~= "/*/"
            and (after == "" or after:match("^%s") or after:match("^[)%]};,]"))
            and not inStringOrLineComment(before:sub(1, -3)) then
            b:Insert(loc, " */")
            c:GotoLoc(loc)
            return true
        end
    elseif r == "/" and blockComment[ft] then
        if before:sub(-2) == "*/" and after:sub(1, 1) == "/" then
            b:Remove(loc, buffer.Loc(loc.X + 1, loc.Y))      -- typed / of a */ that was already there
            return true
        end
    elseif r == "<" and line:match("^%s*#%s*include%s*<$") and after == "" then
        b:Insert(loc, ">")
        c:GotoLoc(loc)
        return true
    elseif r == ">" and after:sub(1, 1) == ">" and line:match("^%s*#%s*include%s*<") then
        b:Remove(loc, buffer.Loc(loc.X + 1, loc.Y))
        return true
    end
    return false
end

function onRune(bp, r)
    if commentRune(bp, r) then return true end
    return alignCloser(bp, r)
end

function preBackspace(bp)
    local b = bp.Buf
    if not blockComment[b.Settings["filetype"]] or bp.Cursor:HasSelection() then return true end
    local before, after = around(bp)
    if before:sub(-2) == "/*" then
        local n = after:match("^ ?%*/") and #after:match("^ ?%*/")
        if n then
            local loc = -bp.Cursor.Loc
            b:Remove(loc, buffer.Loc(loc.X + n, loc.Y))
        end
    end
    return true
end

function preInsertNewline(bp)
    local b, c = bp.Buf, bp.Cursor
    if not blockComment[b.Settings["filetype"]] or c:HasSelection() then return true end
    local before, after, line = around(bp)
    local ws = util.GetLeadingWhitespace(line)
    local loc = -c.Loc

    -- /* | */  ->  three lines
    if before:match("/%*%*?%s*$") and after:match("^%s*%*/") and not inStringOrLineComment(before) then
        local rest = after:gsub("^%s*%*/", "")
        local kept = before:gsub("%s+$", "")
        b:Remove(buffer.Loc(0, loc.Y), buffer.Loc(util.CharacterCountInString(line), loc.Y))
        b:Insert(buffer.Loc(0, loc.Y), kept .. "\n" .. ws .. " * \n" .. ws .. " */" .. rest)
        c:GotoLoc(buffer.Loc(util.CharacterCountInString(ws) + 3, loc.Y + 1))
        snippetsEnd()
        bp:Relocate()
        return false
    end

    -- Enter after the closing " */": back to the code's indentation (drop the one space that lines up the stars)
    if line:match("^%s* %*/") and after:match("^%s*$") and ws:sub(-1) == " " then
        b:Insert(loc, "\n" .. ws:sub(1, -2))
        snippetsEnd()
        bp:Relocate()
        return false
    end

    -- inside a block comment: keep the " * " going
    local star = line:match("^(%s*%*)%s") or line:match("^(%s*%*)$")
    local opener = (not after:match("%*/")) and line:match("^(%s*)/%*%*?") and not line:match("%*/")
        and not inStringOrLineComment(before:match("^(.-)/%*") or "")
    local prefix
    if star and not line:match("^%s*%*/") and #before >= #star and insideBlockComment(b, loc.Y) then
        prefix = star .. " "
    elseif opener and #before >= #line:match("^%s*/%*%*?") then
        prefix = ws .. " * "
    end
    if prefix then
        local tail = after:gsub("^%s+", "")
        b:Remove(loc, buffer.Loc(util.CharacterCountInString(line), loc.Y))
        local cut = before:gsub("%s+$", "")
        b:Remove(buffer.Loc(util.CharacterCountInString(cut), loc.Y), loc)
        b:Insert(buffer.Loc(util.CharacterCountInString(cut), loc.Y), "\n" .. prefix .. tail)
        c:GotoLoc(buffer.Loc(util.CharacterCountInString(prefix), loc.Y + 1))
        snippetsEnd()
        bp:Relocate()
        return false
    end
    return true
end

-- ------------------------------------------------------------------ snippets (your own templates)
-- Templates live in ~/.config/micro/snippets/<filetype>.snippets (C++ = c++.snippets, Python = python.snippets).
-- Type a snippet's name and press Tab: it expands at the current indentation. Inside it, ${1:n} ${2:x} ... are
-- stops: the default text is selected, type over it (or keep it) and Tab jumps to the next; $0 is where the
-- cursor ends. A number used twice is filled in once (no mirroring). Ctrl-E  snip  opens this filetype's file;
-- it is re-read on every Tab, so saved changes work at once.
local config = import("micro/config")

local snip = nil   -- the snippet being filled in: { bp, stops = { {y, x, len, last} ... }, i }

local function snippetFile(ft) return config.ConfigDir .. "/snippets/" .. ft .. ".snippets" end

-- snipmate format: "snippet <name>", then the body, every line indented (tab or spaces); # lines are comments
local function loadSnippets(ft)
    local f = io.open(snippetFile(ft), "r")
    if not f then return {} end
    local all, cur = {}, nil
    for line in f:lines() do
        line = line:gsub("\r$", "")
        local name = line:match("^snippet%s+(%S+)")
        if name then cur = {}; all[name] = cur
        elseif cur and line:match("^%s") then cur[#cur + 1] = line
        elseif cur and line == "" then cur[#cur + 1] = ""
        end
    end
    f:close()
    for _, s in pairs(all) do while #s > 0 and not s[#s]:match("%S") do s[#s] = nil end end
    return all
end

local function runes(s) return util.CharacterCountInString(s) end

-- "a${1:n}b$0" -> "anb", { {n=1, col=1, len=1}, {n=0, col=3, len=0} }
local function parseStops(s)
    local out, marks, i = "", {}, 1
    while i <= #s do
        local a, e, num, def = s:find("^%${(%d+):([^}]*)}", i)
        if not a then a, e, num = s:find("^%${(%d+)}", i); def = "" end
        if not a then a, e, num = s:find("^%$(%d+)", i); def = "" end
        if a then
            marks[#marks + 1] = { n = tonumber(num), col = runes(out), len = runes(def) }
            out, i = out .. def, e + 1
        else
            out, i = out .. s:sub(i, i), i + 1
        end
    end
    return out, marks
end

local function focusStop(bp)
    local s = snip.stops[snip.i]
    local c = bp.Cursor
    c:ResetSelection()
    if s.len > 0 then
        c:SetSelectionStart(buffer.Loc(s.x, s.y))
        c:SetSelectionEnd(buffer.Loc(s.x + s.len, s.y))
    end
    c:GotoLoc(buffer.Loc(s.x + s.len, s.y))
    if s.last then snip = nil end
    bp:Relocate()
end

local function nextStop(bp)
    local s, c = snip.stops[snip.i], bp.Cursor
    if c.Y ~= s.y or c.X < s.x then return false end   -- the cursor left the stop: the snippet is over
    local delta = c.X - (s.x + s.len)                   -- what was typed there moves the rest of that line
    for k = snip.i + 1, #snip.stops do
        local o = snip.stops[k]
        if o.y == s.y and o.x >= s.x + s.len then o.x = o.x + delta end
    end
    snip.i = snip.i + 1
    focusStop(bp)
    return true
end

local function expand(bp)
    local c, b = bp.Cursor, bp.Buf
    if c:HasSelection() or b.HasSuggestions then return false end
    local line = b:Line(c.Y)
    local cut = byteOffset(line, c.X)
    local before, after = line:sub(1, cut), line:sub(cut + 1)
    local word = before:match("([%w_]+)$")
    if not word or after:match("^[%w_]") then return false end
    local prev = before:sub(-#word - 1, -#word - 1)
    if prev == "." or prev == ">" or prev == ":" then return false end   -- a.cp, p->cp, std::cp stay words
    local body = loadSnippets(b.Settings["filetype"])[word]
    if not body then return false end

    local ts = math.max(1, math.floor(b.Settings["tabsize"]))
    local unit = b.Settings["tabstospaces"] and string.rep(" ", ts) or "\t"
    local function width(ws)
        local w = 0
        for ch in ws:gmatch(".") do w = w + (ch == "\t" and ts or 1) end
        return w
    end
    local minw = nil
    for _, l in ipairs(body) do
        if l:match("%S") then
            local w = width(l:match("^%s*"))
            if not minw or w < minw then minw = w end
        end
    end
    minw = minw or 0

    local base = util.GetLeadingWhitespace(line)
    local startX = c.X - #word
    local lines, marks = {}, {}
    for k, l in ipairs(body) do
        local ws, rest = l:match("^(%s*)(.*)$")
        local ind = ""
        if k > 1 and rest ~= "" then
            local w = math.max(0, width(ws) - minw)
            ind = base .. string.rep(unit, math.floor(w / ts)) .. string.rep(" ", w % ts)
        end
        local text, m = parseStops(rest)
        local x0 = (k == 1) and startX or runes(ind)
        for _, mk in ipairs(m) do
            marks[#marks + 1] = { n = mk.n, y = c.Y + k - 1, x = x0 + mk.col, len = mk.len }
        end
        lines[k] = ind .. text
    end

    -- one stop per number, in order 1, 2, ...; $0 (or the end of the snippet) last
    local seen, stops, final = {}, {}, nil
    for _, mk in ipairs(marks) do
        if mk.n == 0 then final = final or mk
        elseif not seen[mk.n] then seen[mk.n] = true; stops[#stops + 1] = mk end
    end
    table.sort(stops, function(p, q) return p.n < q.n end)
    if not final then
        local lastY = c.Y + #lines - 1
        final = { y = lastY, x = (#lines == 1 and startX or 0) + runes(lines[#lines]), len = 0 }
    end
    final.len, final.last = 0, true
    stops[#stops + 1] = final

    b:Remove(buffer.Loc(startX, c.Y), buffer.Loc(c.X, c.Y))
    b:Insert(buffer.Loc(startX, c.Y), table.concat(lines, "\n"))
    snip = { bp = bp, stops = stops, i = 1 }
    focusStop(bp)
    return true
end

-- Tab: next stop of the snippet being filled in, else expand the word before the cursor, else micro's usual Tab
function snippetTab(bp)
    if snip and snip.bp == bp and nextStop(bp) then return true end
    snip = nil
    return expand(bp)
end

function snippetsEnd() snip = nil end   -- Enter ends the snippet (called from onInsertNewline)

function init()   -- micro calls this once its command list exists
    config.MakeCommand("snip", function(bp)
        bp:HandleCommand("tab " .. snippetFile(bp.Buf.Settings["filetype"]))
    end, config.NoComplete)
end

-- ------------------------------------------------------------------ Ctrl+Tab: micro's tabs, or kitty's
-- kitty turns Ctrl+Tab / Ctrl+Shift+Tab into Ctrl+PgDn / Ctrl+PgUp while micro runs (kitty.conf, "micro" block).
-- With several files open they switch micro's tabs; with only one there is nothing to switch to, so they ask kitty
-- (remote control over its socket) to go to its next / previous tab, the terminal.
local micro = import("micro")
local shell = import("micro/shell")
local goos = import("os")

local function tabOrKitty(bp, next)
    if #micro.Tabs().List > 1 then
        if next then bp:NextTab() else bp:PreviousTab() end
        return true
    end
    if goos.Getenv("KITTY_LISTEN_ON") == "" then return false end   -- not in kitty (or over ssh): nothing to do
    local _, err = shell.ExecCommand("kitten", "@", "action", next and "next_tab" or "previous_tab")
    return err == nil
end

function nextTabOrKitty(bp) return tabOrKitty(bp, true) end
function prevTabOrKitty(bp) return tabOrKitty(bp, false) end

-- ---------------------------------------------------------------------------------------------------------------
-- Files without a known extension that say what they are in an Emacs-style first line, as LLVM and the C++ standard
-- library headers do:   // -*- C++ -*-    (libcxx/include/vector, __config, /usr/include/c++/*/map ...)
local modeline = { ["c++"] = "c++", ["c"] = "c", ["python"] = "python", ["tablegen"] = "tablegen", ["cmake"] = "cmake",
                   ["shell-script"] = "shell", ["sh"] = "shell", ["perl"] = "perl", ["llvm"] = "llvm", ["mlir"] = "mlir" }

function onBufferOpen(buf)
    if buf.Settings["filetype"] ~= "unknown" then return end
    local mode = buf:Line(0):match("%-%*%-%s*(.-)%s*;?%s*%-%*%-")
    if not mode then return end
    mode = (mode:match("[Mm]ode:%s*([^;%s]+)") or mode):lower()
    if modeline[mode] then buf:SetOptionNative("filetype", modeline[mode]) end
end
