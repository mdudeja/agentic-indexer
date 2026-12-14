; JSX element references, for grammars that parse JSX (javascript, tsx).
; Lower-case names are intrinsic elements (div, span) and are skipped.

(jsx_opening_element
  name: (identifier) @name
  (#match? @name "^[A-Z]")) @reference.jsx

(jsx_self_closing_element
  name: (identifier) @name
  (#match? @name "^[A-Z]")) @reference.jsx

(jsx_opening_element
  name: (member_expression object: (_) @qualifier property: (property_identifier) @name)) @reference.jsx

(jsx_self_closing_element
  name: (member_expression object: (_) @qualifier property: (property_identifier) @name)) @reference.jsx
