<script setup>
import { ref } from 'vue'
import { CHECKBOX_LABELS, RADIO_LABELS } from '../shared.ts'

let selectValue = ref('option1')
let checkboxValues = ref(new Set())
let radioValue = ref('radio1')
let toggleValue = ref(false)
let progressValue = 45

function toggleCheckbox(idx, checked) {
  let next = new Set(checkboxValues.value)
  if (checked) {
    next.add(`checkbox-${idx}`)
  } else {
    next.delete(`checkbox-${idx}`)
  }
  checkboxValues.value = next
}

function onSelectFocus(e) {
  e.currentTarget.style.borderColor = '#337ab7'
  e.currentTarget.style.outline = '2px solid #337ab7'
  e.currentTarget.style.outlineOffset = '2px'
}

function onSelectBlur(e) {
  e.currentTarget.style.borderColor = '#ddd'
  e.currentTarget.style.outline = 'none'
}

function onBlueFocus(e) {
  e.currentTarget.style.outline = '2px solid #337ab7'
  e.currentTarget.style.outlineOffset = '2px'
}

function onDarkFocus(e) {
  e.currentTarget.style.outline = '2px solid #222'
  e.currentTarget.style.outlineOffset = '2px'
}

function clearOutline(e) {
  e.currentTarget.style.outline = ''
}
</script>

<template>
  <div style="padding: 20px; background-color: #f9f9f9; border-radius: 8px">
    <h3 style="margin-top: 0; margin-bottom: 16px">Settings</h3>
    <div style="margin-bottom: 16px">
      <label style="display: block; margin-bottom: 4px; font-size: 14px">Select Option</label>
      <select
        :value="selectValue"
        style="
          padding: 6px 12px;
          border: 1px solid #ddd;
          border-radius: 4px;
          font-size: 14px;
          width: 100%;
        "
        @change="selectValue = $event.target.value"
        @focus="onSelectFocus"
        @blur="onSelectBlur"
      >
        <option value="option1">Option 1</option>
        <option value="option2">Option 2</option>
        <option value="option3">Option 3</option>
        <option value="option4">Option 4</option>
      </select>
    </div>
    <div
      v-for="(label, idx) in CHECKBOX_LABELS"
      :key="idx"
      style="margin-bottom: 12px; display: flex; align-items: center; gap: 8px"
    >
      <input
        type="checkbox"
        :id="`checkbox-${idx}`"
        :checked="checkboxValues.has(`checkbox-${idx}`)"
        @change="toggleCheckbox(idx, $event.target.checked)"
        @focus="onBlueFocus"
        @blur="clearOutline"
      />
      <label :for="`checkbox-${idx}`" style="font-size: 14px; cursor: pointer">{{ label }}</label>
    </div>
    <div style="margin-bottom: 16px">
      <label
        v-for="(label, idx) in RADIO_LABELS"
        :key="idx"
        style="display: block; margin-bottom: 8px; cursor: pointer"
      >
        <input
          type="radio"
          name="radio-group"
          :value="`radio${idx + 1}`"
          :checked="radioValue === `radio${idx + 1}`"
          style="margin-right: 8px"
          @change="radioValue = $event.target.value"
          @focus="onBlueFocus"
          @blur="clearOutline"
        />
        {{ label }}
      </label>
    </div>
    <div style="margin-bottom: 16px">
      <label style="display: block; margin-bottom: 4px; font-size: 14px">Toggle Switch</label>
      <label
        style="
          display: inline-block;
          position: relative;
          width: 50px;
          height: 24px;
          cursor: pointer;
        "
      >
        <input
          type="checkbox"
          :checked="toggleValue"
          style="opacity: 0; width: 0; height: 0"
          @change="toggleValue = $event.target.checked"
          @focus="onDarkFocus"
          @blur="clearOutline"
        />
        <span
          :style="{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: toggleValue ? '#337ab7' : '#ccc',
            borderRadius: '24px',
            transition: 'background-color 0.3s',
          }"
        >
          <span
            :style="{
              position: 'absolute',
              content: '\&quot;\&quot;',
              height: '18px',
              width: '18px',
              left: '3px',
              bottom: '3px',
              backgroundColor: '#fff',
              borderRadius: '50%',
              transition: 'transform 0.3s',
              transform: toggleValue ? 'translateX(26px)' : 'translateX(0)',
            }"
          ></span>
        </span>
      </label>
    </div>
    <div>
      <label style="display: block; margin-bottom: 4px; font-size: 14px">Progress Bar</label>
      <div
        style="
          width: 100%;
          height: 24px;
          background-color: #eee;
          border-radius: 4px;
          overflow: hidden;
          position: relative;
        "
      >
        <div
          :style="{
            width: `${progressValue}%`,
            height: '100%',
            backgroundColor: '#337ab7',
            transition: 'width 0.3s',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#fff',
            fontSize: '12px',
          }"
        >
          {{ progressValue }}%
        </div>
      </div>
    </div>
  </div>
</template>
