import React, { useState } from 'react'
import { Icon } from './icon'

// A button that counts clicks.
export default function Button({ label }) {
  const [count, setCount] = useState(0)
  const onClick = () => setCount(count + 1)
  return (
    <button onClick={onClick}>
      <Icon name="plus" />
      {label}
    </button>
  )
}
