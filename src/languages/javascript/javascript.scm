; JavaScript-only patterns (node types that differ from TypeScript's grammar).

(field_definition
  property: [(property_identifier) (private_property_identifier)] @name) @definition.field

(class_heritage (identifier) @name) @reference.inherit

(class_heritage
  (member_expression object: (_) @qualifier property: (property_identifier) @name)) @reference.inherit
