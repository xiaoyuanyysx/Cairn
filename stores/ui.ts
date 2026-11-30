import { defineStore } from 'pinia';
import { ref } from 'vue';

export interface FocusTarget {
  target: string;
  filters?: Record<string, string>;
  at: number;
}

export const useUiStore = defineStore('ui', () => {
  const focus = ref<FocusTarget | null>(null);
  const selectedConvIds = ref<string[]>([]);
  const keyword = ref('');
  const toast = ref<{ text: string; kind: 'ok' | 'error' } | null>(null);

  function setFocus(target: string, filters?: Record<string, string>) {
    focus.value = { target, filters, at: Date.now() };
  }

  function isFocus(target: string): boolean {
    return focus.value?.target === target;
  }

  function showToast(text: string, kind: 'ok' | 'error' = 'ok') {
    toast.value = { text, kind };
    setTimeout(() => {
      if (toast.value?.text === text) toast.value = null;
    }, 2800);
  }

  function toggleSelect(id: string) {
    const i = selectedConvIds.value.indexOf(id);
    if (i >= 0) selectedConvIds.value.splice(i, 1);
    else selectedConvIds.value.push(id);
  }

  function clearSelection() {
    selectedConvIds.value = [];
  }

  return { focus, selectedConvIds, keyword, toast, setFocus, isFocus, showToast, toggleSelect, clearSelection };
});
