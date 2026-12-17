import { renderWithProviders as render } from '../../test/helpers'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { api } from '../../api/client'
import { useComposioGallery } from './ConnectionsPageComposioPanel'

const account = {id:'a'.repeat(24),alias:'Personal',status:'active' as const,defaults:[],grants:{}}
beforeEach(() => {
  vi.spyOn(api,'composioAccess').mockResolvedValue({tools:[{slug:'NOTION_SEARCH_NOTION_PAGE',name:'Search pages',readOnly:true,level:'read'}]})
})

const host = vi.hoisted(() => ({ desktop: false }))
vi.mock('../../lib/electron', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/electron')>(),
  get isElectron() { return host.desktop },
}))

function Gallery({hash = ''}:{hash?:string}) {
  const gallery = useComposioGallery(true, '',hash)
  return <>{gallery.toolbar}{gallery.connected}{gallery.cards}</>
}

it('changes access for one bot without granting the owner', async () => {
  vi.spyOn(api, 'composioStatus').mockResolvedValue({
    configured: true, targets: {owner: '', 'bot:one': 'One'},
    apps: [{app: 'gmail', name: 'Gmail', status: 'active', accounts:[account], grants: {}, tools: ['GMAIL_FETCH_EMAILS', 'GMAIL_CREATE_EMAIL_DRAFT']}],
  })
  const update = vi.spyOn(api, 'composioChange').mockResolvedValue({})
  vi.spyOn(api, 'composioCatalog').mockResolvedValue({apps: []})
  render(<Gallery />)
  fireEvent.click(await screen.findByText('Configure access'))
  const bot = await screen.findByRole('combobox', {name: 'One'})
  expect(bot).toHaveTextContent('No access')
  fireEvent.click(bot)
  fireEvent.click(await screen.findByRole('option', {name: 'Read only'}))
  expect(update).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Save'))
  await waitFor(() => expect(update).toHaveBeenCalledWith({action:'access',account:account.id,app:'gmail',permissions:{'bot:one':{mode:'read',default:false}}}))
  vi.restoreAllMocks()
})

it('matches the shared gallery search by app and provider', async () => {
  const { matchesApp } = await import('./ConnectionsPageComposioPanel')
  const app = {app:'clickup', name:'ClickUp'}
  expect(matchesApp(app,'Click Up')).toBe(true)
  expect(matchesApp(app,'Composio')).toBe(true)
  expect(matchesApp(app,'Notion')).toBe(false)
})

it('grants an individual Notion action to a bot from the connected card', async () => {
  vi.spyOn(api, 'composioStatus').mockResolvedValue({
    configured: true, targets: {owner: '', 'bot:one': 'One'},
    apps: [{app: 'notion', name: 'Notion', status: 'active', accounts:[account], grants: {}, tools: []}],
  })
  vi.spyOn(api, 'composioCatalog').mockResolvedValue({apps: [{app:'notion',name:'Notion'}, {app:'clickup',name:'ClickUp'}]})
  vi.spyOn(api, 'composioTools').mockResolvedValue({tools:[{slug:'NOTION_SEARCH_NOTION_PAGE',name:'Search pages',readOnly:true}],cursor:''})
  const update = vi.spyOn(api, 'composioChange').mockResolvedValue({})
  render(<Gallery />)
  expect(await screen.findByText('ClickUp')).toBeVisible()
  fireEvent.click(screen.getByText('Connected via Composio'))
  expect(screen.queryByText('ClickUp')).toBeNull()
  fireEvent.click(screen.getByText('Configure access'))
  fireEvent.click(screen.getByRole('combobox',{name:'One'}))
  fireEvent.click(await screen.findByRole('option',{name:'Custom'}))
  fireEvent.click(await screen.findByRole('checkbox',{name:/Search pages/}))
  fireEvent.click(screen.getByText('Save'))
  await waitFor(() => expect(update).toHaveBeenCalledWith({action:'access',app:'notion',account:account.id,permissions:{'bot:one':{mode:'custom',tools:['NOTION_SEARCH_NOTION_PAGE'],default:false}}}))
  vi.restoreAllMocks()
})

it('explains missing OAuth setup on the TikTok card', async () => {
  vi.spyOn(window, 'open').mockReturnValue(null)
  const { ApiError } = await import('../../api/apiError')
  vi.spyOn(api, 'composioStatus').mockResolvedValue({configured:true,targets:{owner:''},apps:[]})
  vi.spyOn(api, 'composioCatalog').mockResolvedValue({apps:[{app:'tiktok',name:'TikTok',customOAuth:true}]})
  vi.spyOn(api, 'composioChange').mockRejectedValue(new ApiError(409,'setup',JSON.stringify({code:'composio_oauth_required'})))
  render(<Gallery />)
  fireEvent.click(await screen.findByRole('button',{name:'Connect'}))
  expect(await screen.findByRole('alert')).toHaveTextContent(/TikTok.*OAuth/)
  expect(screen.getByRole('link',{name:/Composio/})).toHaveAttribute('href','https://dashboard.composio.dev/~/project/auth-configs')
  vi.restoreAllMocks()
})

it.each(['allowed', 'blocked', 'failed', 'invalid', 'desktop'])('opens Composio from Connect and handles a %s popup flow', async scenario => {
  host.desktop = scenario === 'desktop'
  const tab = {opener: window, location: {replace: vi.fn()}, document: document.implementation.createHTMLDocument(), close: vi.fn(), closed: false}
  const open = vi.spyOn(window,'open').mockReturnValue(scenario === 'blocked' ? null : tab as unknown as Window)
  const url = 'https://connect.composio.dev/link/test'
  const listing = {app:'linkedin',name:'LinkedIn'}
  const empty = {configured:true,targets:{owner:''},apps:[]}
  vi.spyOn(api,'composioStatus').mockResolvedValueOnce(empty).mockResolvedValue({
    ...empty, apps:[{...listing,tools:[],grants:{},status:'pending'}],
  })
  vi.spyOn(api,'composioCatalog').mockResolvedValue({apps:[listing]})
  const change = vi.spyOn(api,'composioChange')
  if (scenario === 'failed') change.mockRejectedValue(new Error('failed'))
  else change.mockResolvedValue({url: scenario === 'invalid' ? 'https://example.com/' : url})
  try {
    render(<Gallery />)
    fireEvent.click(await screen.findByRole('button',{name:'Connect'}))
    if (scenario === 'desktop') {
      await waitFor(() => expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer'))
      expect(open).toHaveBeenCalledOnce()
      return
    }
    expect(open).toHaveBeenCalledWith('', '_blank')
    expect(open.mock.invocationCallOrder[0]).toBeLessThan(change.mock.invocationCallOrder[0])
    if (scenario === 'failed' || scenario === 'invalid') {
      await waitFor(() => expect(tab.close).toHaveBeenCalledOnce())
    } else {
      expect(await screen.findByRole('link',{name:'Open sign-in page'})).toHaveAttribute('href',url)
      if (scenario === 'allowed') {
        expect(tab.opener).toBeNull()
        expect(tab.location.replace).toHaveBeenCalledWith(url)
        expect(tab.close).not.toHaveBeenCalled()
      }
    }
    expect(open).toHaveBeenCalledOnce()
  } finally {
    host.desktop = false
    vi.restoreAllMocks()
  }
})

it('keeps default and permission changes scoped to the selected account', async () => {
  const accounts = ['Personal', 'Work'].map(alias => ({
    id:alias.toLowerCase(), alias, defaults:[], status:'active' as const,
    grants:{'bot:one':'read'}, selected:{},
  }))
  vi.spyOn(api,'composioStatus').mockResolvedValue({configured:true,targets:{'bot:one':'One'},apps:[
    {app:'gmail',name:'Gmail',status:'active',tools:['GMAIL_FETCH_EMAILS','GMAIL_CREATE_EMAIL_DRAFT'],accounts,grants:{}},
  ]})
  vi.spyOn(api,'composioCatalog').mockResolvedValue({apps:[]})
  const change=vi.spyOn(api,'composioChange').mockResolvedValue({})
  render(<Gallery />)
  fireEvent.click((await screen.findAllByText('Manage'))[1])
  fireEvent.click(screen.getByRole('checkbox',{name:/Default/}))
  fireEvent.click(screen.getByText('Save'))
  await waitFor(()=>expect(change).toHaveBeenCalledWith({app:'gmail',action:'access',account:'work',permissions:{'bot:one':{mode:'keep',default:true}}}))
  fireEvent.click((await screen.findAllByText('Manage'))[1])
  fireEvent.click(screen.getByRole('combobox',{name:'One'}))
  fireEvent.click(await screen.findByRole('option',{name:'No access'}))
  fireEvent.click(screen.getByText('Save'))
  await waitFor(()=>expect(change).toHaveBeenCalledWith({app:'gmail',action:'access',account:'work',permissions:{'bot:one':{mode:'off',default:false}}}))
  vi.restoreAllMocks()
})

it('isolates a pending authorization and keeps that account selected after approval', async () => {
  vi.spyOn(window,'open').mockReturnValue(null)
  const first = {id:'a',alias:'Personal',status:'active' as const,grants:{},defaults:[]}
  const row = {app:'linkedin',name:'LinkedIn',status:'active' as const,tools:[],grants:{}}
  const state = (accounts: typeof first[] | Array<Omit<typeof first,'status'> & {status:'pending'|'active'}>) => ({
    configured:true, targets:{owner:''}, apps:[{...row,accounts}],
  })
  const second = {...first,id:'b',alias:'Work'}
  vi.spyOn(api,'composioStatus').mockResolvedValueOnce(state([first]))
    .mockResolvedValueOnce(state([first,{...second,status:'pending'}]))
    .mockResolvedValue(state([first,second]))
  vi.spyOn(api,'composioCatalog').mockResolvedValue({apps:[]})
  const change=vi.spyOn(api,'composioChange').mockResolvedValue({account:'b',url:'https://connect.composio.dev/link/test'})
  try {
    render(<Gallery />)
    fireEvent.click(await screen.findByText('LinkedIn'))
    fireEvent.click(screen.getByRole('button',{name:'Add account'}))
    fireEvent.change(screen.getByRole('textbox'),{target:{value:'Work'}})
    fireEvent.click(screen.getByRole('button',{name:'Connect'}))
    expect(await screen.findByRole('link',{name:'Open sign-in page'})).toBeVisible()
    expect(change).toHaveBeenCalledWith({action:'connect',app:'linkedin',alias:'Work'})
    fireEvent.click(screen.getByRole('button',{name:'Refresh Composio'}))
    await waitFor(()=>expect(screen.queryByRole('link',{name:'Open sign-in page'})).toBeNull())
    expect(await screen.findByRole('combobox',{name:'My chats'})).toHaveTextContent('Read only')
    fireEvent.click(screen.getByText('Later'))
    expect(change).toHaveBeenCalledOnce()
    expect(screen.getByRole('button',{name:'Work'})).toHaveAttribute('aria-pressed','true')
  } finally {
    vi.restoreAllMocks()
  }
})

it('opens only the linked account with no suggested permissions',async()=>{
  vi.spyOn(api,'composioStatus').mockResolvedValue({configured:true,targets:{owner:''},apps:[
    {app:'linkedin',name:'LinkedIn',status:'active',tools:[],grants:{},accounts:[account]},
  ]})
  vi.spyOn(api,'composioCatalog').mockResolvedValue({apps:[]})
  render(<Gallery hash={'#composio-'+account.id}/>)
  expect(await screen.findByRole('combobox',{name:'My chats'})).toHaveTextContent('No access')
  expect(screen.getByText('Save')).toBeDisabled()
  vi.restoreAllMocks()
})

it('discards an open permission draft when switching the bot that owns it', async () => {
  const { ComposioBotApps } = await import('./ComposioBotApps')
  vi.spyOn(api, 'composioStatus').mockResolvedValue({
    configured: true, targets: { 'bot:one': 'One', 'bot:two': 'Two' },
    apps: [{ app: 'linkedin', name: 'LinkedIn', status: 'active', tools: [], grants: {}, accounts: [account] }],
  })
  const change = vi.spyOn(api, 'composioChange').mockResolvedValue({})
  const view = render(<ComposioBotApps name="One" />)
  fireEvent.click(await screen.findByText('Configure access'))
  fireEvent.click(await screen.findByRole('combobox', { name: 'One' }))
  fireEvent.click(await screen.findByRole('option', { name: 'Read only' }))
  view.rerender(<ComposioBotApps name="Two" />)
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(await screen.findByText('Configure access'))
  expect(await screen.findByRole('combobox', { name: 'Two' })).toHaveTextContent('No access')
  expect(screen.getByText('Save')).toBeDisabled()
  expect(change).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})

it('edits only the current bot from its apps section',async()=>{
  const {ComposioBotApps} = await import('./ComposioBotApps')
  vi.spyOn(api,'composioStatus').mockResolvedValue({configured:true,targets:{owner:'','bot:one':'One','bot:two':'Two'},apps:[
    {app:'linkedin',name:'LinkedIn',status:'active',tools:[],grants:{},accounts:[account]},
  ]})
  const change = vi.spyOn(api,'composioChange').mockResolvedValue({})
  render(<ComposioBotApps name="One"/>)
  fireEvent.click(await screen.findByText('Configure access'))
  expect(screen.getAllByRole('combobox')).toHaveLength(1)
  fireEvent.click(await screen.findByRole('combobox',{name:'One'}))
  fireEvent.click(await screen.findByRole('option',{name:'Read only'}))
  fireEvent.click(screen.getByText('Save'))
  await waitFor(()=>expect(change).toHaveBeenCalledWith({app:'linkedin',action:'access',account:account.id,permissions:{'bot:one':{mode:'read',default:false}}}))
  vi.restoreAllMocks()
})
