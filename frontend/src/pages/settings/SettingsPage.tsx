import { useAccounts } from '@/api/accounts'
import { useBankConnections, useBankProviders } from '@/api/bank-sync'
import { DeleteProfileCard } from '@/pages/settings/components/DeleteProfileCard'
import { DeleteProfileDialogue } from '@/pages/settings/components/DeleteProfileDialogue'
import { useOidcIdentities } from '@/api/oidc'
import { AddedSection } from '@/pages/settings/components/AddedSection'
import { FeatureCover } from '@/components/feature-cover/Cover'
import { useFeatureCover } from '@/components/feature-cover/useFeatureCover'
import { BankConnectionsSection } from '@/pages/settings/components/bank-connections-section/Section'
import CategorySettingsSection from '@/pages/settings/components/category-settings-section/Section'
import ImportRulesSettingsSection from '@/pages/settings/components/import-rules-section/Section'
import MerchantSettingsSection from '@/pages/settings/components/merchant-settings-section/Section'
import TagSettingsSection from '@/pages/settings/components/tag-settings-section/Section'
import ProfileSection from '@/pages/settings/components/ProfileSection'
import RunwaySection from '@/pages/settings/components/runway-section/Section'
import { StepUpModal } from '@/components/two-factor/StepUpModal'
import { ExportProgressModal, ExportProgressStep } from '@/components/export/ExportProgressModal'
import { Download } from 'lucide-react'
import { ProviderReauthModal } from '@/pages/settings/components/security-section/ProviderReauthModal'
import SecuritySection from '@/pages/settings/components/security-section/Section'
import { ExportAllDataDialogue } from '@/pages/settings/components/ExportAllDataDialogue'
import { SettingsDesktopSectionSidebar, SettingsMobileSectionMenu } from '@/pages/settings/components/SectionNavigation'
import { SettingsPaneActions } from '@/pages/settings/components/PaneActions'
import TaxAdvantagedCategoriesSection from '@/pages/settings/components/tax-advantaged/tax-advantaged-categories-section/Section'
import { useDeleteProfile } from '@/pages/settings/hooks/useDeleteProfile'
import { useExportAllData } from '@/pages/settings/hooks/useExportAllData'
import { useProfileSettingsForm } from '@/pages/settings/hooks/useProfileSettingsForm'
import { useRunwaySettingsForm } from '@/pages/settings/hooks/useRunwaySettingsForm'
import { useSecuritySettingsForm } from '@/pages/settings/hooks/useSecuritySettingsForm'
import { useSettingsSectionNavigation } from '@/pages/settings/hooks/useSettingsSectionNavigation'
import { listSettingsSections } from '@/pages/settings/settingsNavigation'
import { AddedSettingsSection } from '@/slots/settingsSection'

/**
 * Settings page gathering the profile, security, runway, bank connection, category, merchant, tag,
 * and tax-advantaged panes, and the section a build adds if any, behind one section navigation
 *
 * Bank connections are left out, section and navigation entry alike, for a user the bank-linking
 * check refuses, unless the build has a screen to cover the section with
 *
 * Each pane keeps its own draft, dirty state, and save controls, so saving or discarding one
 * pane leaves the edits in the others alone
 */
export default function SettingsPage() {
  const {
    user,
    profileForm,
    setProfileField,
    firstNameValid,
    isProfileDirty,
    isProfilePending,
    canSaveProfile,
    profileSaveBlockedReason,
    baseCurrencyError,
    profileSaveError,
    profileSaveStatus,
    handleSaveProfile,
    handleDiscardProfile,
  } = useProfileSettingsForm()
  const { data: accounts, isLoading: accountsLoading } = useAccounts()
  const {
    runwayLoading,
    selectableAccounts,
    archivedRunwayAccounts,
    runwaySelection,
    runwayThresholdValues,
    setRunwayThreshold,
    toggleRunwayAccount,
    isRunwayPaneDirty,
    isRunwayPending,
    canSaveRunway,
    runwaySaveError,
    runwaySaveStatus,
    handleSaveRunway,
    handleDiscardRunway,
  } = useRunwaySettingsForm({ accounts, accountsLoading })
  const oidcIdentities = useOidcIdentities()
  // Assume a password until the identities load, so the change-password form is the default view
  const hasPassword = oidcIdentities.data?.has_password ?? true
  const {
    passwordForm,
    setPasswordField,
    newPasswordValid,
    confirmMatches,
    email,
    isSecurityDirty,
    isSecurityPending,
    canSaveSecurity,
    securitySaveBlockedReason,
    passwordSaveError,
    securitySaveStatus,
    handleSaveSecurity,
    handleDiscardSecurity,
    isStepUpOpen,
    verifyPasswordStepUp,
    closeStepUp,
  } = useSecuritySettingsForm({ savedEmail: user?.email ?? '', hasPassword })
  const { data: bankProviders } = useBankProviders()
  const bankSyncCover = useFeatureCover('bank_sync')
  const sections = listSettingsSections(bankProviders, bankSyncCover.status)
  const sectionNavigation = useSettingsSectionNavigation(sections)
  const showBankConnections = sections.some((section) => section.id === 'bank-connections')
  // Until the identities arrive, or when reading them fails, the dialogue shows the deletion running at once
  const deleteProfile = useDeleteProfile(hasPassword, oidcIdentities.data?.profile_deletion_wait_seconds ?? 0)
  const dataExport = useExportAllData(deleteProfile.exportCopy.start, deleteProfile.exportCopy.rangeRefusal)
  // Delete profile's dialogue warns about the bank sync provider's charges for anyone who still has a connection,
  // even where new banks can't be linked, so it asks for the connections whenever it opens
  const { data: bankConnections } = useBankConnections({ enabled: showBankConnections || deleteProfile.dialogueOpen })

  const profileActions = (
    <SettingsPaneActions
      canSave={canSaveProfile}
      saveBlockedReason={profileSaveBlockedReason}
      dirty={isProfileDirty}
      error={profileSaveError}
      onDiscard={handleDiscardProfile}
      onSave={handleSaveProfile}
      pending={isProfilePending}
      status={profileSaveStatus}
    />
  )
  // A passwordless account has no password fields, so its Discard and Save appear only while the email
  // is changed or a request is in flight
  const securityActions =
    hasPassword || isSecurityDirty || securitySaveStatus !== 'idle' ? (
      <SettingsPaneActions
        canSave={canSaveSecurity}
        saveBlockedReason={securitySaveBlockedReason}
        dirty={isSecurityDirty}
        error={passwordSaveError}
        onDiscard={handleDiscardSecurity}
        onSave={handleSaveSecurity}
        pending={isSecurityPending}
        status={securitySaveStatus}
      />
    ) : null
  const runwayActions = (
    <SettingsPaneActions
      canSave={canSaveRunway}
      dirty={isRunwayPaneDirty}
      error={runwaySaveError}
      onDiscard={handleDiscardRunway}
      onSave={handleSaveRunway}
      pending={isRunwayPending}
      status={runwaySaveStatus}
    />
  )
  return (
    <div>
      <header className="app-page-header mb-3 min-[1050px]:mb-4 min-[1200px]:mb-6">
        <h1 className="app-page-title">Settings</h1>
        <p className="app-page-description">
          Manage your profile, security, runway preferences, categories, merchants, tags, import rules, and
          tax-advantaged categories.
        </p>
      </header>

      <SettingsMobileSectionMenu
        sections={sections}
        activeSection={sectionNavigation.activeSection}
        activeSettingsSection={sectionNavigation.activeSettingsSection}
        menuOpen={sectionNavigation.settingsMenuOpen}
        menuStuck={sectionNavigation.settingsMenuStuck}
        sentinelRef={sectionNavigation.mobileSettingsStickySentinelRef}
        menuRef={sectionNavigation.mobileSettingsMenuRef}
        onMenuToggle={sectionNavigation.toggleMobileSettingsMenu}
        onSectionSelect={sectionNavigation.navigateFromMobileMenu}
        onMigrateSelect={sectionNavigation.navigateToMigrate}
        exporting={dataExport.isExporting}
        onExportSelect={() => dataExport.openDialogue('page')}
      />

      <div className="min-[1200px]:grid min-[1200px]:grid-cols-[260px_minmax(0,1fr)] min-[1200px]:gap-10 min-[1200px]:items-start">
        <SettingsDesktopSectionSidebar
          sections={sections}
          activeSection={sectionNavigation.activeSection}
          onSectionSelect={sectionNavigation.navigateToSection}
          onMigrateSelect={sectionNavigation.navigateToMigrate}
          exporting={dataExport.isExporting}
          onExportSelect={() => dataExport.openDialogue('page')}
        />

        <div className="min-w-0 space-y-10">
          <ProfileSection
            user={user}
            form={profileForm}
            onFieldChange={setProfileField}
            firstNameValid={firstNameValid}
            baseCurrencyError={baseCurrencyError}
            userInformationActions={profileActions}
          />
          <SecuritySection
            email={{
              value: email.value,
              error: email.error,
              onChange: email.setEmail,
              onBlur: email.touch,
            }}
            form={passwordForm}
            onFieldChange={setPasswordField}
            newPasswordValid={newPasswordValid}
            confirmMatches={confirmMatches}
            hasPassword={hasPassword}
            actions={securityActions}
          />
          <StepUpModal
            open={isStepUpOpen}
            title="Confirm it's you"
            description="Confirm it's you to change your password."
            allowPasskey
            onClose={closeStepUp}
            onVerify={verifyPasswordStepUp}
          />
          <StepUpModal
            open={email.stepUp.isOpen}
            title="Confirm it's you"
            description="Please confirm it's you to change your email."
            requirePassword
            confirmLabel="Send email"
            allowPasskey
            onClose={email.stepUp.close}
            onVerify={email.stepUp.verify}
          />
          <ProviderReauthModal
            open={email.reauth.chooserOpen}
            providers={email.reauth.linkedProviders}
            busySlug={email.reauth.busySlug}
            onChoose={email.reauth.chooseProvider}
            onClose={email.reauth.closeChooser}
          />
          <RunwaySection
            loading={runwayLoading}
            accounts={selectableAccounts}
            archivedAccounts={archivedRunwayAccounts}
            selection={runwaySelection}
            onToggle={toggleRunwayAccount}
            thresholds={runwayThresholdValues}
            onThresholdChange={setRunwayThreshold}
            actions={runwayActions}
          />

          {showBankConnections && (
            <FeatureCover feature="bank_sync" id="bank-connections" className="scroll-mt-18">
              <BankConnectionsSection />
            </FeatureCover>
          )}

          <CategorySettingsSection />

          <MerchantSettingsSection />

          <TagSettingsSection />

          <ImportRulesSettingsSection />

          <TaxAdvantagedCategoriesSection
            accounts={accounts ?? []}
            userBaseCurrency={user?.base_currency}
            userTimezone={user?.tz}
          />

          {AddedSettingsSection && <AddedSection section={AddedSettingsSection} />}

          <DeleteProfileCard
            onDelete={deleteProfile.open}
            blockedReason={deleteProfile.blockedReason}
            isWaitingForProviders={deleteProfile.isWaitingForProviders}
            leaving={deleteProfile.leaving}
            resuming={deleteProfile.resuming}
            error={deleteProfile.error}
          />
          {/* Siblings share one key space, so each key names its dialogue. Two bare counts that matched would make
              React rebuild one dialogue in place of the other and leave copies of it behind */}
          <DeleteProfileDialogue
            key={`delete-${deleteProfile.dialogueKey}`}
            open={deleteProfile.dialogueOpen}
            hasBankConnections={(bankConnections?.length ?? 0) > 0}
            scheduledFor={deleteProfile.scheduledFor}
            onExport={() => dataExport.openDialogue('stacked', { leaving: true })}
            onConfirm={deleteProfile.confirmTyped}
            onCancel={deleteProfile.cancel}
          />
          <ExportAllDataDialogue
            key={`export-${dataExport.dialogueKey}`}
            open={dataExport.dialogueOpen}
            level={dataExport.dialogueLevel}
            progress={dataExport.progress}
            error={dataExport.error}
            onExport={dataExport.exportRange}
            onRangeChange={dataExport.clearError}
            onClose={dataExport.closeDialogue}
            onCancelExport={dataExport.cancelExport}
          />
          <StepUpModal
            open={deleteProfile.exportCopy.stepUpOpen}
            title="Export all data"
            description="Please confirm it's you to export your data."
            requirePassword
            confirmLabel="Export"
            allowPasskey
            level="stacked"
            onClose={deleteProfile.exportCopy.closeStepUp}
            onVerify={deleteProfile.exportCopy.verify}
            replacement={
              deleteProfile.exportCopy.stepUpProgress && {
                title: 'Exporting your data',
                eyebrow: 'Export',
                RailIcon: Download,
                body: (
                  <ExportProgressStep
                    progress={deleteProfile.exportCopy.stepUpProgress}
                    onCancel={deleteProfile.exportCopy.cancel}
                  />
                ),
                onClose: deleteProfile.exportCopy.cancel,
              }
            }
          />
          <StepUpModal
            open={deleteProfile.stepUpOpen}
            title="Delete profile"
            description="Please confirm it's you to delete your profile and all your data."
            requirePassword
            confirmLabel="Delete profile"
            danger
            allowPasskey
            onClose={deleteProfile.closeStepUp}
            onVerify={deleteProfile.verify}
          />
          <ProviderReauthModal
            open={deleteProfile.reauth.chooserOpen}
            providers={deleteProfile.reauth.linkedProviders}
            busySlug={deleteProfile.reauth.busySlug}
            onChoose={deleteProfile.reauth.chooseProvider}
            onClose={deleteProfile.reauth.closeChooser}
          />
          <ExportProgressModal
            progress={deleteProfile.exportCopy.resumedProgress}
            title="Exporting your data"
            onCancel={deleteProfile.exportCopy.cancel}
          />
        </div>
      </div>
    </div>
  )
}
