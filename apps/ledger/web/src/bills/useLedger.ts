import type { Bill, BillCategory, BillSummary, CategoryId, RecognizedBillDraft } from '@t-box/ledger-contracts'
import { useDialog } from '@t-box/ui-kit/useDialog'
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { bookState } from '../books/bookStore'
import { featureApi } from '../features/api'
import { createRequestId } from '../runtime'

import { manualDraft, prepareBills, recognizedDrafts, summarizeDrafts } from './billDrafts'
import { formatBillCategory, formatDate, formatMoney, localDate } from './format'
import { createLedgerApi } from './ledgerApi'

export function useLedger(props: {
  ledgerId: string
  month?: string
  billId?: string
  openRevision?: number
}) {
  const api = createLedgerApi(props.ledgerId)
  let operationKey = createRequestId()
  let operationBody = ''
  const month = ref(props.month || localDate().slice(0, 7))
  const filter = ref<'all' | 'expense' | 'income'>('all')
  const search = ref('')
  const extraFilters = reactive({
    categoryId: '',
    memberId: '',
    minAmount: '',
    maxAmount: '',
    start: '',
    end: '',
  })
  const query = ref('')
  const page = ref(1)
  const pageSize = 20
  const revision = ref(0)
  watch(
    () => props.openRevision,
    () => {
      if (props.month) {
        month.value = props.month
      }
      resetFilters()
      page.value = 1
      revision.value++
    },
  )
  const bills = ref<Bill[]>([])
  const total = ref(0)
  const summary = ref<BillSummary>({
    income: '0.00',
    expense: '0.00',
    balance: '0.00',
    count: 0,
    categories: [],
  })
  const loading = ref(true)
  const error = ref('')
  const toast = ref('')
  const editorOpen = ref(false)
  const confirmationOpen = ref(false)
  const { dialog: confirmation, closed: confirmationClosed, target: confirmationTarget } = useDialog(() => confirmationOpen.value)
  const amountInput = ref<{ focus: () => void }>()
  const editingId = ref<string | null>(null)
  const deletingBill = ref<Bill | null>(null)
  const saving = ref(false)
  const deleting = ref(false)
  const formError = ref('')
  const deleteError = ref('')
  const drafts = ref([manualDraft()])
  const activeIndex = ref(0)
  const draft = computed(() => drafts.value[activeIndex.value]!)
  const selection = computed(() => summarizeDrafts(drafts.value))
  function selectDraft(index: number) {
    activeIndex.value = index
    formError.value = ''
  }
  function applyRecognition(results: RecognizedBillDraft[], resourceId?: string) {
    if (!results.length || editingId.value || !editorOpen.value) {
      return
    }
    const entries = recognizedDrafts(results, draft.value, resourceId)
    selectDraft(0)
    drafts.value = entries
  }
  let controller: AbortController | undefined
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let toastTimer: ReturnType<typeof setTimeout> | undefined

  const monthTitle = computed(() => `${Number(month.value.slice(5))} 月`)
  const yearTitle = computed(() => month.value.slice(0, 4))
  const isCurrentMonth = computed(
    () => month.value === localDate().slice(0, 7),
  )
  const pageCount = computed(() =>
    Math.max(1, Math.ceil(total.value / pageSize)),
  )
  const hasFilters = computed(
    () =>
      filter.value !== 'all' ||
      Boolean(query.value) ||
      Object.values(extraFilters).some(Boolean),
  )
  const categoryList = ref<BillCategory[]>([])
  const recentIds = ref<string[]>([])
  const categories = computed(() =>
    categoryList.value
      .filter(
        (item) =>
          item.type === draft.value.type &&
          (item.active !== false || item.id === draft.value.category),
      )
      .sort(
        (a, b) =>
          Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
          (!recentIds.value.includes(a.id)
            ? 999
            : recentIds.value.indexOf(a.id)) -
            (!recentIds.value.includes(b.id)
              ? 999
              : recentIds.value.indexOf(b.id)) ||
              (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
      ),
  )
  const categoryFormVisible = ref(false)
  const categorySaving = ref(false)
  function categoryInfo(id: CategoryId) {
    return categoryList.value.find((item) => item.id === id)
  }
  function categorySaved(category: BillCategory) {
    const index = categoryList.value.findIndex(
      (item) => item.id === category.id,
    )
    if (index < 0) {
      categoryList.value.push(category)
    } else {
      categoryList.value[index] = category
    }
    if (draft.value.type === category.type) {
      draft.value.category = category.id
    }
    categoryFormVisible.value = false
  }
  const groups = computed(() => {
    const result: { date: string, bills: Bill[] }[] = []
    for (const bill of bills.value) {
      const previous = result[result.length - 1]
      if (previous?.date === bill.date) {
        previous.bills.push(bill)
      } else {
        result.push({ date: bill.date, bills: [bill] })
      }
    }
    return result
  })
  const expensesByCategory = computed(() => {
    const positive = summary.value.categories.filter(
      (item) => Number(item.amount) > 0,
    )
    const total = positive.reduce((sum, item) => sum + Number(item.amount), 0)
    return positive.map((item) => ({
      ...item,
      percent: total > 0 ? (Number(item.amount) / total) * 100 : 0,
    }))
  })

  function categoryLabel(id: CategoryId) {
    return categoryInfo(id)?.label || '未知分类'
  }
  function categoryPath(id: CategoryId) {
    return formatBillCategory(categoryInfo(id))
  }

  async function loadBills() {
    controller?.abort()
    const current = new AbortController()
    controller = current
    loading.value = true
    error.value = ''
    const params = new URLSearchParams({
      month: month.value,
      page: String(page.value),
      pageSize: String(pageSize),
    })
    for (const [key, value] of Object.entries(extraFilters)) {
      if (value) {
        params.set(key, value)
      }
    }
    if (extraFilters.start && extraFilters.end) {
      params.delete('month')
    }
    if (filter.value !== 'all') {
      params.set('type', filter.value)
    }
    if (query.value) {
      params.set('q', query.value)
    }
    try {
      const [listResponse, summaryResponse, categoryResponse, recents] =
        await Promise.all([
          api.list(params, current.signal),
          api.summary(month.value, current.signal),
          api.categories(current.signal),
          featureApi(props.ledgerId).get<{ categoryId: string }[]>(
            '/categories/recent',
          ),
        ])
      if (current.signal.aborted) {
        return
      }
      categoryList.value = categoryResponse.data
      recentIds.value = recents.map((r) => r.categoryId)
      bills.value = listResponse.data
      total.value = listResponse.meta.total
      summary.value = summaryResponse.data
      if (page.value > pageCount.value) {
        page.value = pageCount.value
      }
    } catch (cause) {
      if (current.signal.aborted) {
        return
      }
      error.value =
        cause instanceof Error ? cause.message : '账单加载失败，请稍后重试。'
    } finally {
      if (!current.signal.aborted) {
        loading.value = false
      }
    }
  }

  watch(
    [month, filter, query, () => JSON.stringify(extraFilters)],
    () => {
      page.value = 1
    },
    { flush: 'sync' },
  )
  watch(
    [
      month,
      filter,
      query,
      page,
      revision,
      () => bookState.revision,
      () => JSON.stringify(extraFilters),
    ],
    loadBills,
    { immediate: true },
  )
  watch(search, (value) => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      query.value = value.trim()
    }, 250)
  })
  function setBillType(type: 'income' | 'expense') {
    if (draft.value.type !== type) {
      draft.value.type = type
      draft.value.category = categories.value[0]?.id ?? ''
    }
  }

  function moveMonth(offset: number) {
    const [year, currentMonth] = month.value.split('-').map(Number)
    if (!year || !currentMonth) {
      return
    }
    const date = new Date(year, currentMonth - 1 + offset, 1)
    const next = localDate(date).slice(0, 7)
    if (next >= '1900-01' && next <= '9999-12') {
      month.value = next
    }
  }

  function selectMonth(event: Event) {
    const input = event.target as HTMLInputElement
    if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(input.value) && input.value >= '1900-01') {
      month.value = input.value
    } else {
      input.value = month.value
    }
  }

  function resetFilters() {
    clearTimeout(searchTimer)
    search.value = ''
    query.value = ''
    filter.value = 'all'
    for (const key of Object.keys(
      extraFilters,
    ) as (keyof typeof extraFilters)[]) {
      extraFilters[key] = ''
    }
  }

  function announce(message: string) {
    clearTimeout(toastTimer)
    toast.value = message
    toastTimer = setTimeout(() => {
      toast.value = ''
    }, 3500)
  }

  async function openEditor(bill?: Bill) {
    editingId.value = bill?.id || null
    operationBody = ''
    operationKey = createRequestId()
    formError.value = ''
    categoryFormVisible.value = false
    selectDraft(0)
    drafts.value = [manualDraft(bill)]
    if (!categories.value.some((category) => category.id === draft.value.category)) {
      draft.value.category = categories.value[0]?.id ?? ''
    }
    editorOpen.value = true
  }

  async function openCopy(bill: Bill) {
    await openEditor(bill)
    editingId.value = null
    draft.value.date = localDate()
  }

  function closeEditor() {
    if (!saving.value && !categorySaving.value) {
      editorOpen.value = false
    }
  }

  async function saveBill() {
    if (saving.value || categorySaving.value) {
      return
    }
    const prepared = prepareBills(drafts.value, categoryList.value, !!editingId.value)
    if (!prepared.inputs) {
      selectDraft(prepared.index)
      formError.value = (drafts.value.length > 1 ? `第 ${prepared.index + 1} 笔：` : '') + prepared.error
      await nextTick()
      if (prepared.focusAmount) {
        amountInput.value?.focus()
      }
      return
    }
    const { inputs } = prepared
    const input = inputs[0]!
    saving.value = true
    formError.value = ''
    const wasEditing = Boolean(editingId.value)
    try {
      const payload = JSON.stringify({ id: editingId.value, inputs })
      if (payload !== operationBody) {
        operationBody = payload
        operationKey = createRequestId()
      }
      if (editingId.value) {
        await api.update(editingId.value, input, operationKey)
      } else if (inputs.length > 1) {
        await api.createBatch(inputs, operationKey)
      } else {
        await api.create(input, operationKey)
      }
      month.value = input.date.slice(0, 7)
      resetFilters()
      page.value = 1
      revision.value++
      saving.value = false
      editorOpen.value = false
      announce(wasEditing ? '账单已更新' : inputs.length > 1 ? `已记下 ${inputs.length} 笔账单` : '已记下一笔账单')
    } catch (cause) {
      formError.value =
        cause instanceof Error ? cause.message : '保存失败，请重试。'
    } finally {
      saving.value = false
    }
  }

  function openDelete(bill: Bill) {
    deletingBill.value = bill
    deleteError.value = ''
    confirmationOpen.value = true
  }

  function closeDelete() {
    if (!deleting.value) {
      confirmationOpen.value = false
    }
  }

  async function removeBill() {
    if (!deletingBill.value || deleting.value) {
      return
    }
    deleting.value = true
    deleteError.value = ''
    try {
      await api.remove(deletingBill.value.id)
      revision.value++
      deleting.value = false
      confirmationOpen.value = false
      announce('账单已删除')
    } catch (cause) {
      deleteError.value =
        cause instanceof Error ? cause.message : '删除失败，请重试。'
    } finally {
      deleting.value = false
    }
  }

  onBeforeUnmount(() => {
    controller?.abort()
    clearTimeout(searchTimer)
    clearTimeout(toastTimer)
  })

  return {
    month,
    extraFilters,
    allCategories: categoryList,
    openCopy,
    filter,
    search,
    page,
    total,
    bills,
    summary,
    loading,
    error,
    toast,
    editorOpen,
    confirmation,
    amountInput,
    drafts,
    activeIndex,
    selection,
    selectDraft,
    applyRecognition,
    setBillType,
    confirmationClosed,
    confirmationTarget,
    editingId,
    deletingBill,
    saving,
    deleting,
    formError,
    deleteError,
    draft,
    monthTitle,
    yearTitle,
    isCurrentMonth,
    pageCount,
    hasFilters,
    categories,
    categoryInfo,
    categoryPath,
    categoryFormVisible,
    categorySaving,
    categorySaved,
    groups,
    expensesByCategory,
    categoryLabel,
    loadBills,
    moveMonth,
    selectMonth,
    resetFilters,
    openEditor,
    closeEditor,
    saveBill,
    openDelete,
    closeDelete,
    removeBill,
    formatDate,
    formatMoney,
  }
}
