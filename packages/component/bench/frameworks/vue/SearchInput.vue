<script setup>
import { ref } from 'vue'

let value = ref('')
let focused = ref(false)
</script>

<template>
  <input
    type="text"
    placeholder="Search..."
    :value="value"
    :style="{
      padding: '8px 12px',
      border: `1px solid ${focused ? '#337ab7' : '#ddd'}`,
      borderRadius: '4px',
      fontSize: '14px',
      width: '300px',
      outline: focused ? '2px solid #337ab7' : 'none',
      outlineOffset: '2px',
    }"
    @input="value = $event.target.value"
    @focus="focused = true"
    @blur="focused = false"
  />
</template>
