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

-- ------------------------------------------------------------------ indentation, VS Code style
-- micro's autoclose plugin already turns  {|}  + Enter into an indented block. These two cover the rest:
--   Enter after a line ending in { ( [  (or : in Python) indents the new line one level;
--   typing } ) ] as the first thing on a line lines it up with the line holding its opening bracket.
local closerOf = { ["{"] = "}", ["("] = ")", ["["] = "]" }
local openerOf = { ["}"] = "{", [")"] = "(", ["]"] = "[" }

function onInsertNewline(bp)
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

function onRune(bp, r)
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
