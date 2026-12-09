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
