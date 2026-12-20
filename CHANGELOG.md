# Changelog

Changes to ForgePad, newest first. Work in progress is listed under **Unreleased**.

## Unreleased (1.4.x)

### Fixed

- On Linux, the help text for buttons and other controls appears when the pointer rests on them,
  without having to move it again.

## 1.4.0 (2026-12-20)

### Added

- Links in rendered tables can be followed: hover for Navigate, or Ctrl+click. A plain
  click still edits the table. (#22)
- The mouse wheel scrolls the tab strip. (#21)

### Fixed

- Selected text is now visible in code blocks, quotes and inline code in Rendered mode. (#23)
- Following a link, search hit or template to a tab that is already open scrolls to the
  right place instead of jumping back to the old position. (#24)
- A newly opened file starts at the top instead of where the last tab was scrolled, and
  Back returns to the latest scroll position when the caret hasn't moved. (#24)
- On Linux, the tab strip's scroll bar sits below the tabs instead of covering them. (#21)
