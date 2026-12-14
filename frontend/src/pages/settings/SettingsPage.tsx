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
import { motion, useReducedMotion } from 'motion/react'
import { ProviderReauthModal } from '@/pages/settings/components/security-section/ProviderReauthModal'
import SecuritySection from '@/pages/settings/components/security-section/Section'
import { ExportAllDataDialogue } from '@/pages/settings/components/ExportAllDataDialogue'
import {
  SettingsBackLink,
  SettingsDesktopGroupSidebar,
  SettingsSectionIndex,
} from '@/pages/settings/components/SectionNavigation'
import { SettingsPaneActions } from '@/pages/settings/components/PaneActions'
import TaxAdvantagedCategoriesSection from '@/pages/settings/components/tax-advantaged/tax-advantaged-categories-section/Section'
import { useDeleteProfile } from '@/pages/settings/hooks/useDeleteProfile'
import { useExportAllData } from '@/pages/settings/hooks/useExportAllData'
import { useProfileSettingsForm } from '@/pages/settings/hooks/useProfileSettingsForm'
import { useRunwaySettingsForm } from '@/pages/settings/hooks/useRunwaySettingsForm'
import { useSecuritySettingsForm } from '@/pages/settings/hooks/useSecuritySettingsForm'
import { useSettingsSectionNavigation } from '@/pages/settings/hooks/useSettingsSectionNavigation'
import {
  ADDED_SETTINGS_SECTION_ID,
  listSettingsSections,
  type SettingsSectionId,
} from '@/pages/settings/settingsNavigation'
import { AddedSettingsSection } from '@/slots/settingsSection'

/**
 * Settings page showing a group's sections together, chosen from a menu of groups on a wide screen, and one section from a
 * list of sections on a narrower one: profile, security, your data, runway, tax-advantaged categories,
 * categories, merchants, tags, import rules, bank connections, and the section a build adds if any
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
  const reducedMotion = useReducedMotion()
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
  const { activeSection, showsSectionList, showsWholeGroup, contentKey, isCompact } = sectionNavigation
  // On a narrow screen a section opens on its own, under a way back to the list of sections in place of the
  // page's heading
  const showsBackLink = isCompact && !showsSectionList
  // A wide screen, or one just narrowed from it, shows every section of the chosen group, one under another,
  // and a narrow one only the chosen section
  const activeGroup = sections.find((section) => section.id === activeSection)?.group
  const shows = (id: SettingsSectionId) =>
    !showsSectionList &&
    (!showsWholeGroup
      ? activeSection === id
      : sections.some((section) => section.id === id && section.group === activeGroup))

  return (
    // On a wide screen the page reaches down to 24 pixels above the bottom of the screen at least, below
    // the page area's 40 pixels of top padding, so the group menu's column reaches that far down and holds
    // Migrate and Export all data at the same height on every group
    <div className="min-[1200px]:flex min-[1200px]:min-h-[calc(100dvh-64px)] min-[1200px]:flex-col">
      {showsBackLink ? (
        <SettingsBackLink onBack={sectionNavigation.navigateToSectionList} />
      ) : (
        <header className="app-page-header mb-4 min-[1200px]:mb-6">
          <h1 className="app-page-title">Settings</h1>
          <p className="app-page-description">Your account, your plans and how the app sorts your money.</p>
        </header>
      )}

      <div className="min-[1200px]:grid min-[1200px]:flex-1 min-[1200px]:grid-cols-[220px_minmax(0,1fr)] min-[1200px]:items-start min-[1200px]:gap-10">
        <SettingsDesktopGroupSidebar
          sections={sections}
          activeSection={activeSection}
          onSectionSelect={sectionNavigation.navigateToSection}
          onMigrateSelect={sectionNavigation.navigateToMigrate}
          exporting={dataExport.isExporting}
          onExportSelect={() => dataExport.openDialogue('page')}
        />

        <div className="min-w-0">
          {/* The sections fill the whole space beside the group menu, one under another, so a wide screen
              stretches their fields instead of leaving empty space on the right. Opening another group, or
              another section or the list on a narrow screen, fades the new content in as it rises a few
              pixels, at once for a reader who asks for less motion. A link to a section of the shown group
              keeps its content in place */}
          <motion.div
            key={contentKey}
            className="settings-sections flex flex-col gap-12"
            initial={reducedMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
          >
            {showsSectionList && (
              <SettingsSectionIndex
                sections={sections}
                onSectionSelect={sectionNavigation.openSectionFromList}
                onMigrateSelect={sectionNavigation.navigateToMigrate}
                exporting={dataExport.isExporting}
                onExportSelect={() => dataExport.openDialogue('page')}
              />
            )}
            {shows('profile') && (
              <ProfileSection
                form={profileForm}
                onFieldChange={setProfileField}
                firstNameValid={firstNameValid}
                baseCurrencyError={baseCurrencyError}
                userInformationActions={profileActions}
              />
            )}
            {shows('security') && (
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
            )}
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
            {shows('runway') && (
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
            )}
            {shows('import-rules') && <ImportRulesSettingsSection />}
            {shows('bank-connections') && (
              <FeatureCover feature="bank_sync" id="bank-connections">
                <BankConnectionsSection />
              </FeatureCover>
            )}
            {shows('categories') && <CategorySettingsSection />}
            {shows('merchants') && <MerchantSettingsSection />}
            {shows('tags') && <TagSettingsSection />}
            {shows('tax-advantaged-categories') && (
              <TaxAdvantagedCategoriesSection
                accounts={accounts ?? []}
                userBaseCurrency={user?.base_currency}
                userTimezone={user?.tz}
              />
            )}
            {shows(ADDED_SETTINGS_SECTION_ID) && AddedSettingsSection && (
              <AddedSection section={AddedSettingsSection} />
            )}
            {shows('delete-profile') && (
              <DeleteProfileCard
                onDelete={deleteProfile.open}
                blockedReason={deleteProfile.blockedReason}
                isWaitingForProviders={deleteProfile.isWaitingForProviders}
                leaving={deleteProfile.leaving}
                resuming={deleteProfile.resuming}
                error={deleteProfile.error}
              />
            )}
          </motion.div>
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
