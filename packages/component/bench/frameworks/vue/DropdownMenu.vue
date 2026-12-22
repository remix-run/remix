<script setup>
import { ref } from 'vue'
import { DROPDOWN_ACTIONS } from '../shared.ts'

defineProps({
  rowId: Number,
})

let open = ref(false)
let hovered = ref(false)

function onFocus(e) {
  e.currentTarget.style.outline = '2px solid #222'
  e.currentTarget.style.outlineOffset = '2px'
}

function onBlur(e) {
  e.currentTarget.style.outline = ''
}

function onItemEnter(e) {
  e.currentTarget.style.backgroundColor = '#f5f5f5'
}

function onItemLeave(e) {
  e.currentTarget.style.backgroundColor = '#fff'
}
</script>

<template>
  <div style="position: relative; display: inline-block">
    <button
      class="btn btn-primary"
      :style="{
        padding: '4px 8px',
        fontSize: '12px',
        backgroundColor: hovered ? '#286090' : '#337ab7',
      }"
      @click.stop="open = !open"
      @mouseenter="hovered = true"
      @mouseleave="hovered = false"
      @focus="onFocus"
      @blur="onBlur"
    >
      ⋮
    </button>
    <div
      v-if="open"
      style="
        position: absolute;
        top: 100%;
        right: 0;
        background-color: #fff;
        border: 1px solid #ddd;
        border-radius: 4px;
        box-shadow: 0 4px 8px rgba(0, 0, 0, 0.1);
        z-index: 1000;
        min-width: 150px;
        margin-top: 4px;
      "
      @mouseleave="open = false"
    >
      <div
        v-for="(action, idx) in DROPDOWN_ACTIONS"
        :key="idx"
        :style="{
          padding: '8px 12px',
          cursor: 'pointer',
          borderBottom: idx < DROPDOWN_ACTIONS.length - 1 ? '1px solid #eee' : 'none',
        }"
        @click.stop="open = false"
        @mouseenter="onItemEnter"
        @mouseleave="onItemLeave"
      >
        {{ action }}
      </div>
    </div>
  </div>
</template>
